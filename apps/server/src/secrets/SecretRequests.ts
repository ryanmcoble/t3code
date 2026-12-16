// Answers stay in the secret store behind one-use refs; orchestration records only request status.
// Consuming tools keep values out of transcripts, projections, clients and model context.
// A `file` request instead moves its value to an owner-only file for the agent's own shell.
import { pipe } from "effect/Function";
import {
  CommandId,
  CredentialDeliveryFormat,
  CredentialKind,
  type CredentialDeleteInput,
  type CredentialDeleteResult,
  type CredentialKeychainError,
  type CredentialSummary,
  type CredentialUpsertInput,
  SecretRef,
  SecretRequestError,
  type ProjectId,
  type SecretRequestAnswerInput,
  type ThreadId,
} from "@t3tools/contracts";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Effect's Crypto has no createHmac.
import * as NodeCrypto from "node:crypto";

import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as Metrics from "../observability/Metrics.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { formatCredentialInputForDelivery, makeCredentialKeychain } from "./CredentialKeychain.ts";

const SECRET_REF_PREFIX = "secret-ref:";
const storeName = (ref: SecretRef) => `secret-request-${ref.slice(SECRET_REF_PREFIX.length)}`;
const REF_PATTERN = /^secret-ref:[0-9a-f]{32}$/;
const SECRET_REF_TTL_MS = 24 * 60 * 60 * 1000;
const STORE_NAME_PATTERN = /^(secret-request-[0-9a-f]{32})\.bin$/;
const FILE_NAME_PATTERN = /^[0-9a-f]{32}(\.partial)?$/;

const refFor = (salt: string, threadId: ThreadId, turnItemId: string) =>
  SecretRef.make(
    `${SECRET_REF_PREFIX}${NodeCrypto.createHmac("sha256", salt)
      .update(`${threadId}\u0000${turnItemId}`)
      .digest("hex")
      .slice(0, 32)}`,
  );

const StoredSecret = Schema.fromJsonString(
  Schema.Struct({
    projectId: Schema.String,
    value: Schema.String,
    savedAt: Schema.Number,
    format: Schema.optionalKey(CredentialDeliveryFormat),
    credentialKind: Schema.optionalKey(CredentialKind),
    credentialName: Schema.optionalKey(Schema.String),
  }),
);
const encodeStored = Schema.encodeEffect(StoredSecret);
const decodeStored = Schema.decodeUnknownOption(StoredSecret);

export interface SavedSecretMetadata {
  readonly format?: CredentialDeliveryFormat;
  readonly credentialKind?: CredentialKind;
  readonly credentialName?: string;
}

export class SecretRequests extends Context.Service<
  SecretRequests,
  {
    readonly answer: (input: SecretRequestAnswerInput) => Effect.Effect<void, SecretRequestError>;
    readonly savedRef: (input: {
      readonly threadId: ThreadId;
      readonly turnItemId: string;
    }) => Effect.Effect<Option.Option<SecretRef>>;
    readonly savedMetadata: (input: {
      readonly threadId: ThreadId;
      readonly turnItemId: string;
    }) => Effect.Effect<SavedSecretMetadata>;
    readonly consume: (input: {
      readonly ref: SecretRef;
      readonly projectId: ProjectId;
    }) => Effect.Effect<string, SecretRequestError>;
    /** Moves a saved `file` request's value to an owner-only file and returns its path. */
    readonly saveToFile: (input: {
      readonly threadId: ThreadId;
      readonly turnItemId: string;
    }) => Effect.Effect<string, SecretRequestError>;
    readonly listCredentials: () => Effect.Effect<
      ReadonlyArray<CredentialSummary>,
      CredentialKeychainError
    >;
    readonly upsertCredential: (
      input: CredentialUpsertInput,
    ) => Effect.Effect<CredentialSummary, CredentialKeychainError>;
    readonly deleteCredential: (
      input: CredentialDeleteInput,
    ) => Effect.Effect<CredentialDeleteResult, CredentialKeychainError>;
  }
>()("t3/secrets/SecretRequests") {}

const make = Effect.gen(function* () {
  const store = yield* ServerSecretStore.ServerSecretStore;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const keychain = yield* makeCredentialKeychain(store);
  // Beside the store's own files so the same owner-only directory and cleanup rules apply.
  const filesDir = store.directory === undefined ? undefined : path.join(store.directory, "files");

  const salt = Buffer.from(
    yield* store.getOrCreateRandom("secret-request-salt", 32).pipe(Effect.orDie),
  ).toString("hex");

  const answerLock = yield* Semaphore.make(1);
  const reusableName = (scope: ReadonlyArray<string>) =>
    `reusable-credential-${NodeCrypto.createHmac("sha256", salt)
      .update(scope.map((part) => `${part.length}:${part}`).join(""))
      .digest("hex")}`;

  const answer: SecretRequests["Service"]["answer"] = Effect.fn("SecretRequests.answer")(
    function* (input) {
      yield* Effect.annotateCurrentSpan({
        "orchestration_v2.thread_id": input.threadId,
        "secret_request.answer": input.answer.type,
      });
      const records = yield* threadManagement
        .getThreadRecords(input.threadId, ["runs", "turnItems"], {
          turnItemTypes: ["secret_request"],
          messageRoles: [],
        })
        .pipe(Effect.mapError((cause) => new SecretRequestError({ reason: "load_failed", cause })));
      const item = records.turnItems.find((candidate) => candidate.id === input.turnItemId);
      if (item?.type !== "secret_request" || item.runId === null || item.nodeId === null) {
        return yield* new SecretRequestError({ reason: "not_found" });
      }
      if (item.secretStatus !== "pending") {
        return yield* new SecretRequestError({ reason: "already_answered" });
      }
      const run = records.runs.find((candidate) => candidate.id === item.runId);
      if (run === undefined || ThreadManagementService.isTerminalRunStatus(run.status)) {
        return yield* new SecretRequestError({ reason: "agent_stopped" });
      }
      const reusable = reusableName([
        records.thread.projectId,
        run.providerInstanceId,
        item.label,
        item.reason,
      ]);
      const fileDelivery = item.delivery === "file";
      if (
        fileDelivery &&
        (input.answer.type === "reuse" ||
          input.answer.type === "forget" ||
          (input.answer.type === "save" && input.answer.remember))
      ) {
        return yield* new SecretRequestError({ reason: "reusable_file_delivery" });
      }
      const storeFailure = (cause: unknown) =>
        new SecretRequestError({ reason: "store_failed", cause });
      if (input.answer.type === "forget") {
        yield* store.remove(reusable).pipe(Effect.mapError(storeFailure));
        return;
      }
      let value: string | null = null;
      let metadata: SavedSecretMetadata = {};
      if (input.answer.type === "save") {
        value = input.answer.secret;
        metadata = { format: "raw" };
      } else if (input.answer.type === "save_credential") {
        const formatted = formatCredentialInputForDelivery(input.answer.credential);
        if (formatted === null) {
          return yield* new SecretRequestError({ reason: "missing_secret" });
        }
        value = formatted.value;
        metadata = {
          format: formatted.format,
          credentialKind: formatted.credentialKind,
          credentialName: formatted.credentialName,
        };
      } else if (input.answer.type === "use_credential") {
        const resolved = yield* keychain
          .resolveForDelivery(input.answer.credentialId)
          .pipe(
            Effect.mapError((error) =>
              error.reason === "not_found"
                ? new SecretRequestError({ reason: "credential_not_found" })
                : storeFailure(error),
            ),
          );
        value = resolved.value;
        metadata = {
          format: resolved.format,
          credentialKind: resolved.credentialKind,
          credentialName: resolved.credentialName,
        };
      } else if (input.answer.type === "reuse") {
        value = yield* store.get(reusable).pipe(
          Effect.mapError(storeFailure),
          Effect.flatMap((stored) =>
            Option.isSome(stored)
              ? Effect.succeed(new TextDecoder().decode(stored.value))
              : Effect.fail(new SecretRequestError({ reason: "reusable_unavailable" })),
          ),
        );
        metadata = { format: "raw" };
      }
      if (value !== null) {
        const encoded = yield* encodeStored({
          projectId: records.thread.projectId,
          value,
          savedAt: yield* Clock.currentTimeMillis,
          ...(metadata.format !== undefined ? { format: metadata.format } : {}),
          ...(metadata.credentialKind !== undefined
            ? { credentialKind: metadata.credentialKind }
            : {}),
          ...(metadata.credentialName !== undefined
            ? { credentialName: metadata.credentialName }
            : {}),
        }).pipe(Effect.orDie);
        yield* store
          .create(
            storeName(refFor(salt, input.threadId, item.id)),
            new TextEncoder().encode(encoded),
          )
          .pipe(
            Effect.catchIf(ServerSecretStore.isSecretAlreadyExistsError, () => Effect.void),
            Effect.mapError(storeFailure),
          );
      }
      const secretStatus = value === null ? "declined" : "saved";
      yield* threadManagement
        .dispatch({
          type: "secret_request.record",
          commandId: CommandId.make(`secret-request:${item.id}:${secretStatus}`),
          threadId: input.threadId,
          runId: item.runId,
          nodeId: item.nodeId,
          turnItemId: item.id,
          label: item.label,
          reason: item.reason,
          ...(item.placeholder === undefined ? {} : { placeholder: item.placeholder }),
          ...(item.delivery === undefined ? {} : { delivery: item.delivery }),
          ...(item.credentialKind === undefined ? {} : { credentialKind: item.credentialKind }),
          ...(item.credentialId === undefined ? {} : { credentialId: item.credentialId }),
          ...(item.host === undefined ? {} : { host: item.host }),
          secretStatus,
        })
        .pipe(
          Effect.mapError((cause) => new SecretRequestError({ reason: "record_failed", cause })),
          // Clear failed saves so the pending card can be answered again.
          Effect.tapError(() =>
            value !== null
              ? pipe(refFor(salt, input.threadId, item.id), storeName, removeLogged)
              : Effect.void,
          ),
        );
      if (value === null) return;
      // The wait may have closed the card; delete unrecorded answers because no one receives their refs.
      const recorded = yield* threadManagement
        .getThreadRecords(input.threadId, ["turnItems"], {
          turnItemTypes: ["secret_request"],
          messageRoles: [],
        })
        .pipe(
          Effect.mapError((cause) => new SecretRequestError({ reason: "record_failed", cause })),
        );
      const card = recorded.turnItems.find((candidate) => candidate.id === item.id);
      if (card?.type === "secret_request" && card.secretStatus !== "saved") {
        yield* pipe(refFor(salt, input.threadId, item.id), storeName, removeLogged);
        return yield* new SecretRequestError({ reason: "agent_stopped" });
      }
      if (input.answer.type === "save" && input.answer.remember) {
        yield* store
          .set(reusable, new TextEncoder().encode(value))
          .pipe(Effect.mapError(storeFailure));
      }
      const saveKeychainEntry = Effect.fn("SecretRequests.saveKeychainEntry")(function* (
        entryInput: CredentialUpsertInput,
      ) {
        const baseName = entryInput.name.trim();
        if (baseName.length === 0) return;
        const existingEntries = yield* keychain.list().pipe(Effect.orElseSucceed(() => []));
        const takenNames = new Set(existingEntries.map((entry) => entry.name.toLowerCase()));
        let candidateName = baseName;
        let suffix = 2;
        while (takenNames.has(candidateName.toLowerCase())) {
          candidateName = `${baseName} (${suffix})`;
          suffix += 1;
        }
        yield* keychain
          .upsert({
            ...entryInput,
            name: candidateName,
            notes: entryInput.notes ?? item.reason,
          })
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning("Could not save secret request answer to keychain", {
                reason: error.reason,
              }),
            ),
          );
      });
      if (input.answer.type === "save" && input.answer.saveToKeychainName !== undefined) {
        yield* saveKeychainEntry({
          kind: "token",
          name: input.answer.saveToKeychainName,
          token: value,
          ...(item.host === undefined ? {} : { host: item.host }),
        });
      } else if (input.answer.type === "save_credential" && input.answer.saveToKeychain === true) {
        yield* saveKeychainEntry(input.answer.credential);
      }
    },
    (effect) => effect.pipe(answerLock.withPermits(1)),
  );

  const savedRef: SecretRequests["Service"]["savedRef"] = Effect.fn("SecretRequests.savedRef")(
    function* (input) {
      const ref = refFor(salt, input.threadId, input.turnItemId);
      const stored = yield* store.get(storeName(ref)).pipe(Effect.orElseSucceed(Option.none));
      return Option.map(stored, () => ref);
    },
  );

  const savedMetadata: SecretRequests["Service"]["savedMetadata"] = Effect.fn(
    "SecretRequests.savedMetadata",
  )(function* (input) {
    const ref = refFor(salt, input.threadId, input.turnItemId);
    const stored = yield* store.get(storeName(ref)).pipe(Effect.orElseSucceed(Option.none));
    const decoded = Option.flatMap(stored, (bytes) =>
      decodeStored(new TextDecoder().decode(bytes)),
    );
    if (Option.isNone(decoded)) return {};
    return {
      ...(decoded.value.format !== undefined ? { format: decoded.value.format } : {}),
      ...(decoded.value.credentialKind !== undefined
        ? { credentialKind: decoded.value.credentialKind }
        : {}),
      ...(decoded.value.credentialName !== undefined
        ? { credentialName: decoded.value.credentialName }
        : {}),
    };
  });

  const removeLogged = (name: string) =>
    store.remove(name).pipe(
      Effect.as(true),
      Effect.catch((error) =>
        Effect.logWarning("Could not delete a secret request value", {
          errorTag: error._tag,
        }).pipe(Effect.as(false)),
      ),
    );

  // Serialize get/remove so concurrent consumers cannot read the same one-use ref.
  const consumeLock = yield* Semaphore.make(1);
  const consume: SecretRequests["Service"]["consume"] = (input) =>
    consumeRef(input).pipe(
      consumeLock.withPermits(1),
      Effect.tap(() => Metrics.increment(Metrics.secretRefsConsumedTotal, { result: "used" })),
      Effect.tapError(() =>
        Metrics.increment(Metrics.secretRefsConsumedTotal, { result: "rejected" }),
      ),
      Effect.withSpan("SecretRequests.consume"),
    );

  /** A live ref's value, left in the store. */
  const readRef = Effect.fn("SecretRequests.readRef")(function* (input: {
    readonly ref: SecretRef;
    readonly projectId: ProjectId;
  }) {
    if (!REF_PATTERN.test(input.ref))
      return yield* new SecretRequestError({ reason: "invalid_ref" });
    const stored = yield* store
      .get(storeName(input.ref))
      .pipe(Effect.mapError((cause) => new SecretRequestError({ reason: "read_failed", cause })));
    const decoded = Option.flatMap(stored, (bytes) =>
      decodeStored(new TextDecoder().decode(bytes)),
    );
    if (Option.isNone(decoded) || decoded.value.projectId !== input.projectId) {
      return yield* new SecretRequestError({ reason: "ref_unavailable" });
    }
    if ((yield* Clock.currentTimeMillis) - decoded.value.savedAt > SECRET_REF_TTL_MS) {
      yield* removeLogged(storeName(input.ref));
      return yield* new SecretRequestError({ reason: "ref_expired" });
    }
    return decoded.value.value;
  });

  const consumeRef = Effect.fn("SecretRequests.consumeRef")(function* (input: {
    readonly ref: SecretRef;
    readonly projectId: ProjectId;
  }) {
    const value = yield* readRef(input);
    // One use: the value moves into whatever consumed it. If it cannot be
    // deleted, it is not handed out, so a ref is never used twice.
    if (!(yield* removeLogged(storeName(input.ref)))) {
      return yield* new SecretRequestError({ reason: "consume_failed" });
    }
    return value;
  });

  const saveToFile: SecretRequests["Service"]["saveToFile"] = Effect.fn(
    "SecretRequests.saveToFile",
  )(function* (input) {
    const records = yield* threadManagement
      .getThreadRecords(input.threadId, ["turnItems"], {
        turnItemTypes: ["secret_request"],
        messageRoles: [],
      })
      .pipe(Effect.mapError((cause) => new SecretRequestError({ reason: "load_failed", cause })));
    const item = records.turnItems.find((candidate) => candidate.id === input.turnItemId);
    // Only a card that told the user the agent's commands can read the value may write it out.
    if (
      item?.type !== "secret_request" ||
      item.secretStatus !== "saved" ||
      item.delivery !== "file"
    ) {
      return yield* new SecretRequestError({ reason: "not_a_file_request" });
    }
    if (filesDir === undefined) return yield* new SecretRequestError({ reason: "store_failed" });
    const ref = refFor(salt, input.threadId, item.id);
    const file = path.join(filesDir, ref.slice(SECRET_REF_PREFIX.length));
    return yield* Effect.gen(function* () {
      // One use: the file counts as delivered only once the stored copy is gone. A retry with the
      // same clientRequestId gets the file the first call wrote and finishes that removal.
      const removeStored = removeLogged(storeName(ref)).pipe(
        Effect.flatMap((removed) =>
          removed ? Effect.succeed(file) : new SecretRequestError({ reason: "consume_failed" }),
        ),
      );
      if (yield* fileSystem.exists(file).pipe(Effect.orElseSucceed(() => false))) {
        return yield* removeStored;
      }
      // The stored value goes only after the file is complete, so a failed write can retry.
      const value = yield* readRef({ ref, projectId: records.thread.projectId });
      const partial = `${file}.partial`;
      yield* fileSystem.makeDirectory(filesDir, { recursive: true, mode: 0o700 }).pipe(
        Effect.andThen(fileSystem.chmod(filesDir, 0o700)),
        Effect.andThen(fileSystem.remove(partial, { force: true })),
        // `wx` never follows or replaces an existing path.
        Effect.andThen(
          fileSystem.writeFile(partial, new TextEncoder().encode(value), {
            flag: "wx",
            mode: 0o600,
          }),
        ),
        Effect.andThen(fileSystem.rename(partial, file)),
        Effect.mapError((cause) => new SecretRequestError({ reason: "store_failed", cause })),
      );
      return yield* removeStored;
    }).pipe(consumeLock.withPermits(1));
  });

  const sweepExpired = Effect.gen(function* () {
    if (store.directory === undefined) return;
    const now = yield* Clock.currentTimeMillis;
    const names = (yield* fileSystem.readDirectory(store.directory)).flatMap((file) => {
      const match = STORE_NAME_PATTERN.exec(file);
      return match?.[1] === undefined ? [] : [match[1]];
    });
    let removed = 0;
    for (const name of names) {
      const stored = yield* store.get(name).pipe(Effect.orElseSucceed(Option.none));
      const decoded = Option.flatMap(stored, (bytes) =>
        decodeStored(new TextDecoder().decode(bytes)),
      );
      if (Option.isSome(decoded) && now - decoded.value.savedAt <= SECRET_REF_TTL_MS) continue;
      if (yield* removeLogged(name)) removed += 1;
    }
    yield* Effect.annotateCurrentSpan({ "secret_request.expired_removed": removed });
  }).pipe(
    Effect.catchCause((cause) => Effect.logWarning("Could not sweep expired secret refs", cause)),
    Effect.withSpan("SecretRequests.sweepExpired"),
  );
  const sweepExpiredFiles = Effect.gen(function* () {
    if (filesDir === undefined || !(yield* fileSystem.exists(filesDir))) return;
    const now = yield* Clock.currentTimeMillis;
    let removed = 0;
    for (const name of yield* fileSystem.readDirectory(filesDir)) {
      if (!FILE_NAME_PATTERN.test(name)) continue;
      const file = path.join(filesDir, name);
      const { mtime } = yield* fileSystem.stat(file);
      if (Option.exists(mtime, (time) => now - time.getTime() <= SECRET_REF_TTL_MS)) continue;
      yield* fileSystem.remove(file);
      removed += 1;
    }
    yield* Effect.annotateCurrentSpan({ "secret_request.expired_files_removed": removed });
  }).pipe(
    Effect.catchCause((cause) => Effect.logWarning("Could not sweep expired secret files", cause)),
    Effect.withSpan("SecretRequests.sweepExpiredFiles"),
  );
  const sweep = Effect.andThen(sweepExpired, sweepExpiredFiles);
  yield* sweep;
  yield* sweep.pipe(
    Effect.delay("1 hour"),
    Effect.repeat(Schedule.spaced("1 hour")),
    Effect.forkScoped,
  );

  return SecretRequests.of({
    answer,
    savedRef,
    savedMetadata,
    consume,
    saveToFile,
    listCredentials: keychain.list,
    upsertCredential: keychain.upsert,
    deleteCredential: keychain.remove,
  });
});

export const layer = Layer.effect(SecretRequests, make);
