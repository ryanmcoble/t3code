// Reusable credential keychain stored in ServerSecretStore (0600 owner-only files).
// Metadata lives in a separate index from secret payloads so list APIs and MCP tools never read secrets.
import {
  CredentialId,
  CredentialKeychainError,
  CredentialSummary,
  type CredentialDeleteInput,
  type CredentialDeleteResult,
  type CredentialDeliveryFormat,
  type CredentialKind,
  type CredentialUpsertInput,
} from "@t3tools/contracts";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Effect's Crypto has no randomBytes.
import * as NodeCrypto from "node:crypto";

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import type * as ServerSecretStore from "../auth/ServerSecretStore.ts";

const INDEX_KEY = "credential-keychain-index";
const secretKey = (id: CredentialId) => `credential-keychain-secret-${id}`;

const StoredIndex = Schema.fromJsonString(Schema.Array(CredentialSummary));
const encodeIndex = Schema.encodeEffect(StoredIndex);
const decodeIndex = Schema.decodeUnknownOption(StoredIndex);

const StoredSecretPayload = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("password"),
      password: Schema.String,
    }),
    Schema.Struct({
      kind: Schema.Literal("token"),
      token: Schema.String,
    }),
    Schema.Struct({
      kind: Schema.Literal("oauth_client"),
      clientSecret: Schema.String,
    }),
  ]),
);
type StoredSecretPayload = typeof StoredSecretPayload.Type;
const encodeSecretPayload = Schema.encodeEffect(StoredSecretPayload);
const decodeSecretPayload = Schema.decodeUnknownOption(StoredSecretPayload);

const normalizeNullable = (value: string | null | undefined): string | null => {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const normalizeOptionalSecret = (value: string | undefined): string | undefined => {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const sortSummaries = (items: ReadonlyArray<CredentialSummary>): ReadonlyArray<CredentialSummary> =>
  items.toSorted((left, right) => {
    const byName = left.name.toLowerCase().localeCompare(right.name.toLowerCase());
    return byName !== 0 ? byName : left.id.localeCompare(right.id);
  });

export interface ResolvedKeychainCredential {
  readonly summary: CredentialSummary;
  readonly value: string;
  readonly format: CredentialDeliveryFormat;
  readonly credentialKind: CredentialKind;
  readonly credentialName: string;
}

export interface CredentialKeychainApi {
  readonly list: () => Effect.Effect<ReadonlyArray<CredentialSummary>, CredentialKeychainError>;
  readonly upsert: (
    input: CredentialUpsertInput,
  ) => Effect.Effect<CredentialSummary, CredentialKeychainError>;
  readonly remove: (
    input: CredentialDeleteInput,
  ) => Effect.Effect<CredentialDeleteResult, CredentialKeychainError>;
  readonly resolveForDelivery: (
    id: CredentialId,
  ) => Effect.Effect<ResolvedKeychainCredential, CredentialKeychainError>;
}

const storeFailure = (cause: unknown) =>
  new CredentialKeychainError({ reason: "store_failed", cause });

const formatPayloadForDelivery = (
  summary: CredentialSummary,
  payload: StoredSecretPayload,
): { readonly value: string; readonly format: CredentialDeliveryFormat } => {
  if (payload.kind === "token") {
    return { value: payload.token, format: "raw" };
  }
  if (payload.kind === "password") {
    return {
      value: JSON.stringify({
        kind: "password",
        username: summary.username ?? "",
        password: payload.password,
        ...(summary.host !== null ? { host: summary.host } : {}),
      }),
      format: "json",
    };
  }
  return {
    value: JSON.stringify({
      kind: "oauth_client",
      clientId: summary.clientId ?? "",
      clientSecret: payload.clientSecret,
      ...(summary.tokenUrl !== null ? { tokenUrl: summary.tokenUrl } : {}),
      ...(summary.scopes !== null ? { scopes: summary.scopes } : {}),
      ...(summary.host !== null ? { host: summary.host } : {}),
    }),
    format: "json",
  };
};

export const formatCredentialInputForDelivery = (
  input: CredentialUpsertInput,
): {
  readonly value: string;
  readonly format: CredentialDeliveryFormat;
  readonly credentialKind: CredentialKind;
  readonly credentialName: string;
} | null => {
  const credentialName = input.name.trim();
  const host = normalizeNullable(input.host);
  if (input.kind === "token") {
    const token = normalizeOptionalSecret(input.token);
    if (token === undefined) return null;
    return { value: token, format: "raw", credentialKind: "token", credentialName };
  }
  if (input.kind === "password") {
    const password = normalizeOptionalSecret(input.password);
    if (password === undefined) return null;
    return {
      value: JSON.stringify({
        kind: "password",
        username: input.username.trim(),
        password,
        ...(host !== null ? { host } : {}),
      }),
      format: "json",
      credentialKind: "password",
      credentialName,
    };
  }
  const clientSecret = normalizeOptionalSecret(input.clientSecret);
  if (clientSecret === undefined) return null;
  const tokenUrl = normalizeNullable(input.tokenUrl);
  const scopes = normalizeNullable(input.scopes);
  return {
    value: JSON.stringify({
      kind: "oauth_client",
      clientId: input.clientId.trim(),
      clientSecret,
      ...(tokenUrl !== null ? { tokenUrl } : {}),
      ...(scopes !== null ? { scopes } : {}),
      ...(host !== null ? { host } : {}),
    }),
    format: "json",
    credentialKind: "oauth_client",
    credentialName,
  };
};

export const makeCredentialKeychain = Effect.fn("CredentialKeychain.make")(function* (
  store: ServerSecretStore.ServerSecretStore["Service"],
): Effect.fn.Return<CredentialKeychainApi> {
  const lock = yield* Semaphore.make(1);

  const readIndex = (): Effect.Effect<ReadonlyArray<CredentialSummary>, CredentialKeychainError> =>
    store.get(INDEX_KEY).pipe(
      Effect.mapError(storeFailure),
      Effect.map((stored) => {
        if (Option.isNone(stored)) return [];
        const decoded = decodeIndex(new TextDecoder().decode(stored.value));
        return Option.isSome(decoded) ? sortSummaries(decoded.value) : [];
      }),
    );

  const writeIndex = Effect.fn("CredentialKeychain.writeIndex")(function* (
    items: ReadonlyArray<CredentialSummary>,
  ) {
    const encoded = yield* encodeIndex(sortSummaries(items)).pipe(Effect.orDie);
    yield* store
      .set(INDEX_KEY, new TextEncoder().encode(encoded))
      .pipe(Effect.mapError(storeFailure));
  });

  const readSecretPayload = (
    id: CredentialId,
  ): Effect.Effect<Option.Option<StoredSecretPayload>, CredentialKeychainError> =>
    store.get(secretKey(id)).pipe(
      Effect.mapError(storeFailure),
      Effect.map((stored) =>
        Option.flatMap(stored, (bytes) => decodeSecretPayload(new TextDecoder().decode(bytes))),
      ),
    );

  const list: CredentialKeychainApi["list"] = () =>
    readIndex().pipe(lock.withPermits(1), Effect.withSpan("CredentialKeychain.list"));

  const upsert: CredentialKeychainApi["upsert"] = Effect.fn("CredentialKeychain.upsert")(
    function* (input) {
      const entries = yield* readIndex();
      const existing =
        input.id !== undefined ? entries.find((entry) => entry.id === input.id) : undefined;
      if (input.id !== undefined && existing === undefined) {
        return yield* new CredentialKeychainError({ reason: "not_found" });
      }

      const normalizedName = input.name.trim();
      if (normalizedName.length === 0) {
        return yield* new CredentialKeychainError({ reason: "invalid_input" });
      }
      const duplicate = entries.find(
        (entry) =>
          entry.id !== existing?.id && entry.name.toLowerCase() === normalizedName.toLowerCase(),
      );
      if (duplicate !== undefined) {
        return yield* new CredentialKeychainError({ reason: "duplicate_name" });
      }

      const id =
        existing?.id ?? CredentialId.make(`cred_${NodeCrypto.randomBytes(12).toString("hex")}`);
      const existingPayload =
        existing !== undefined && existing.kind === input.kind
          ? yield* readSecretPayload(existing.id)
          : Option.none<StoredSecretPayload>();

      let nextPayload: StoredSecretPayload;
      if (input.kind === "password") {
        const supplied = normalizeOptionalSecret(input.password);
        const kept =
          Option.isSome(existingPayload) && existingPayload.value.kind === "password"
            ? existingPayload.value.password
            : undefined;
        const password = supplied ?? kept;
        if (password === undefined) {
          return yield* new CredentialKeychainError({ reason: "missing_secret" });
        }
        nextPayload = { kind: "password", password };
      } else if (input.kind === "token") {
        const supplied = normalizeOptionalSecret(input.token);
        const kept =
          Option.isSome(existingPayload) && existingPayload.value.kind === "token"
            ? existingPayload.value.token
            : undefined;
        const token = supplied ?? kept;
        if (token === undefined) {
          return yield* new CredentialKeychainError({ reason: "missing_secret" });
        }
        nextPayload = { kind: "token", token };
      } else {
        const supplied = normalizeOptionalSecret(input.clientSecret);
        const kept =
          Option.isSome(existingPayload) && existingPayload.value.kind === "oauth_client"
            ? existingPayload.value.clientSecret
            : undefined;
        const clientSecret = supplied ?? kept;
        if (clientSecret === undefined) {
          return yield* new CredentialKeychainError({ reason: "missing_secret" });
        }
        nextPayload = { kind: "oauth_client", clientSecret };
      }

      const now = DateTime.formatIso(yield* DateTime.now);
      const summary: CredentialSummary = {
        id,
        name: normalizedName,
        kind: input.kind,
        host: normalizeNullable(input.host),
        notes: normalizeNullable(input.notes),
        username: input.kind === "password" ? input.username.trim() : null,
        headerName: input.kind === "token" ? normalizeNullable(input.headerName) : null,
        prefix: input.kind === "token" ? normalizeNullable(input.prefix) : null,
        clientId: input.kind === "oauth_client" ? input.clientId.trim() : null,
        tokenUrl: input.kind === "oauth_client" ? normalizeNullable(input.tokenUrl) : null,
        scopes: input.kind === "oauth_client" ? normalizeNullable(input.scopes) : null,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        lastUsedAt: existing?.lastUsedAt ?? null,
      };

      const encodedPayload = yield* encodeSecretPayload(nextPayload).pipe(Effect.orDie);
      yield* store
        .set(secretKey(id), new TextEncoder().encode(encodedPayload))
        .pipe(Effect.mapError(storeFailure));

      const nextEntries =
        existing !== undefined
          ? entries.map((entry) => (entry.id === id ? summary : entry))
          : [...entries, summary];
      yield* writeIndex(nextEntries);
      return summary;
    },
    (effect) => effect.pipe(lock.withPermits(1)),
  );

  const remove: CredentialKeychainApi["remove"] = Effect.fn("CredentialKeychain.remove")(
    function* (input) {
      const entries = yield* readIndex();
      const exists = entries.some((entry) => entry.id === input.id);
      if (!exists) {
        yield* store.remove(secretKey(input.id)).pipe(Effect.ignore);
        return { id: input.id, deleted: false };
      }
      yield* writeIndex(entries.filter((entry) => entry.id !== input.id));
      yield* store.remove(secretKey(input.id)).pipe(Effect.mapError(storeFailure));
      return { id: input.id, deleted: true };
    },
    (effect) => effect.pipe(lock.withPermits(1)),
  );

  const resolveForDelivery: CredentialKeychainApi["resolveForDelivery"] = Effect.fn(
    "CredentialKeychain.resolveForDelivery",
  )(
    function* (id) {
      const entries = yield* readIndex();
      const summary = entries.find((entry) => entry.id === id);
      if (summary === undefined) {
        return yield* new CredentialKeychainError({ reason: "not_found" });
      }
      const payload = yield* readSecretPayload(id);
      if (Option.isNone(payload)) {
        return yield* new CredentialKeychainError({ reason: "not_found" });
      }
      const now = DateTime.formatIso(yield* DateTime.now);
      const updatedSummary: CredentialSummary = { ...summary, lastUsedAt: now };
      yield* writeIndex(entries.map((entry) => (entry.id === id ? updatedSummary : entry)));
      const formatted = formatPayloadForDelivery(updatedSummary, payload.value);
      return {
        summary: updatedSummary,
        value: formatted.value,
        format: formatted.format,
        credentialKind: updatedSummary.kind,
        credentialName: updatedSummary.name,
      };
    },
    (effect) => effect.pipe(lock.withPermits(1)),
  );

  return { list, upsert, remove, resolveForDelivery };
});
