import { assert, it } from "@effect/vitest";
import { CredentialId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { makeCredentialKeychain } from "./CredentialKeychain.ts";

const makeMemoryStore = () => {
  const stored = new Map<string, Uint8Array>();
  const store = ServerSecretStore.ServerSecretStore.of({
    get: (name) => Effect.sync(() => Option.fromNullishOr(stored.get(name))),
    set: (name, value) => Effect.sync(() => void stored.set(name, value)),
    create: (name, value) =>
      stored.has(name)
        ? Effect.fail(
            new ServerSecretStore.SecretStorePersistError({
              resource: name,
              cause: new PlatformError.PlatformError(
                new PlatformError.SystemError({
                  _tag: "AlreadyExists",
                  module: "FileSystem",
                  method: "open",
                }),
              ),
            } as never),
          )
        : Effect.sync(() => void stored.set(name, value)),
    getOrCreateRandom: (name, bytes) =>
      Effect.sync(() => {
        const existing = stored.get(name);
        if (existing) return existing;
        const value = new Uint8Array(bytes).fill(1);
        stored.set(name, value);
        return value;
      }),
    remove: (name) => Effect.sync(() => void stored.delete(name)),
  });
  return { store, stored };
};

it.effect(
  "stores password, token, and oauth_client credentials without leaking secrets in metadata",
  () =>
    Effect.gen(function* () {
      const { store, stored } = makeMemoryStore();
      const keychain = yield* makeCredentialKeychain(store);

      const passwordCred = yield* keychain.upsert({
        kind: "password",
        name: "Staging Login",
        host: "https://staging.example.com",
        username: "admin@example.com",
        password: "super-secret-password",
        notes: "Staging admin account",
      });
      const tokenCred = yield* keychain.upsert({
        kind: "token",
        name: "GitHub PAT",
        host: "api.github.com",
        token: "ghp_super_secret_token",
        headerName: "Authorization",
        prefix: "Bearer",
      });
      const oauthCred = yield* keychain.upsert({
        kind: "oauth_client",
        name: "Stripe OAuth",
        host: "connect.stripe.com",
        clientId: "ca_123456",
        clientSecret: "sk_live_secret_value",
        tokenUrl: "https://connect.stripe.com/oauth/token",
        scopes: "read_write",
      });

      const list = yield* keychain.list();
      assert.deepEqual(
        list.map((entry) => entry.name),
        ["GitHub PAT", "Staging Login", "Stripe OAuth"],
      );

      const indexJson = new TextDecoder().decode(stored.get("credential-keychain-index")!);
      assert.notInclude(indexJson, "super-secret-password");
      assert.notInclude(indexJson, "ghp_super_secret_token");
      assert.notInclude(indexJson, "sk_live_secret_value");

      const resolvedToken = yield* keychain.resolveForDelivery(tokenCred.id);
      assert.equal(resolvedToken.format, "raw");
      assert.equal(resolvedToken.value, "ghp_super_secret_token");
      assert.isNotNull(resolvedToken.summary.lastUsedAt);

      const resolvedPassword = yield* keychain.resolveForDelivery(passwordCred.id);
      assert.equal(resolvedPassword.format, "json");
      assert.deepEqual(JSON.parse(resolvedPassword.value), {
        kind: "password",
        username: "admin@example.com",
        password: "super-secret-password",
        host: "https://staging.example.com",
      });

      const resolvedOauth = yield* keychain.resolveForDelivery(oauthCred.id);
      assert.equal(resolvedOauth.format, "json");
      assert.deepEqual(JSON.parse(resolvedOauth.value), {
        kind: "oauth_client",
        clientId: "ca_123456",
        clientSecret: "sk_live_secret_value",
        tokenUrl: "https://connect.stripe.com/oauth/token",
        scopes: "read_write",
        host: "connect.stripe.com",
      });
    }),
);

it.effect("preserves secrets on metadata edits, rejects duplicate names, and deletes cleanly", () =>
  Effect.gen(function* () {
    const { store, stored } = makeMemoryStore();
    const keychain = yield* makeCredentialKeychain(store);

    const created = yield* keychain.upsert({
      kind: "token",
      name: "Linear API",
      token: "lin_api_initial",
    });

    const duplicateErr = yield* keychain
      .upsert({
        kind: "token",
        name: "linear api",
        token: "lin_api_other",
      })
      .pipe(Effect.flip);
    assert.equal(duplicateErr.reason, "duplicate_name");

    const updated = yield* keychain.upsert({
      id: created.id,
      kind: "token",
      name: "Linear API Prod",
      host: "api.linear.app",
    });
    assert.equal(updated.name, "Linear API Prod");
    assert.equal(updated.host, "api.linear.app");
    const kept = yield* keychain.resolveForDelivery(created.id);
    assert.equal(kept.value, "lin_api_initial");

    const kindChangeMissingSecret = yield* keychain
      .upsert({
        id: created.id,
        kind: "password",
        name: "Linear API Prod",
        username: "ops@example.com",
      })
      .pipe(Effect.flip);
    assert.equal(kindChangeMissingSecret.reason, "missing_secret");

    const removed = yield* keychain.remove({ id: created.id });
    assert.isTrue(removed.deleted);
    assert.deepEqual(yield* keychain.list(), []);
    assert.isFalse(stored.has(`credential-keychain-secret-${created.id}`));

    const missing = yield* keychain
      .resolveForDelivery(CredentialId.make("cred_missing"))
      .pipe(Effect.flip);
    assert.equal(missing.reason, "not_found");
  }),
);
