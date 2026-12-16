import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "./baseSchemas.ts";

const CREDENTIAL_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

export const CredentialId = TrimmedNonEmptyString.check(
  Schema.isPattern(CREDENTIAL_ID_PATTERN),
).pipe(Schema.brand("CredentialId"));
export type CredentialId = typeof CredentialId.Type;

export const CredentialKind = Schema.Literals(["password", "token", "oauth_client"]);
export type CredentialKind = typeof CredentialKind.Type;

export const CredentialDeliveryFormat = Schema.Literals(["raw", "json"]);
export type CredentialDeliveryFormat = typeof CredentialDeliveryFormat.Type;

const OptionalNullableText = Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString));

/** Safe keychain metadata exposed to UI and MCP tools. Never contains secret material. */
export const CredentialSummary = Schema.Struct({
  id: CredentialId,
  name: TrimmedNonEmptyString,
  kind: CredentialKind,
  host: Schema.NullOr(TrimmedNonEmptyString),
  notes: Schema.NullOr(TrimmedNonEmptyString),
  username: Schema.NullOr(TrimmedNonEmptyString),
  headerName: Schema.NullOr(TrimmedNonEmptyString),
  prefix: Schema.NullOr(TrimmedNonEmptyString),
  clientId: Schema.NullOr(TrimmedNonEmptyString),
  tokenUrl: Schema.NullOr(TrimmedNonEmptyString),
  scopes: Schema.NullOr(TrimmedNonEmptyString),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  lastUsedAt: Schema.NullOr(IsoDateTime),
});
export type CredentialSummary = typeof CredentialSummary.Type;

const CredentialUpsertBase = {
  id: Schema.optionalKey(CredentialId),
  name: TrimmedNonEmptyString,
  host: OptionalNullableText,
  notes: OptionalNullableText,
} as const;

export const CredentialUpsertInput = Schema.Union([
  Schema.Struct({
    ...CredentialUpsertBase,
    kind: Schema.Literal("password"),
    username: TrimmedNonEmptyString,
    password: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    ...CredentialUpsertBase,
    kind: Schema.Literal("token"),
    token: Schema.optionalKey(Schema.String),
    headerName: OptionalNullableText,
    prefix: OptionalNullableText,
  }),
  Schema.Struct({
    ...CredentialUpsertBase,
    kind: Schema.Literal("oauth_client"),
    clientId: TrimmedNonEmptyString,
    clientSecret: Schema.optionalKey(Schema.String),
    tokenUrl: OptionalNullableText,
    scopes: OptionalNullableText,
  }),
]);
export type CredentialUpsertInput = typeof CredentialUpsertInput.Type;

export const CredentialListResult = Schema.Struct({
  credentials: Schema.Array(CredentialSummary),
});
export type CredentialListResult = typeof CredentialListResult.Type;

export const CredentialDeleteInput = Schema.Struct({
  id: CredentialId,
});
export type CredentialDeleteInput = typeof CredentialDeleteInput.Type;

export const CredentialDeleteResult = Schema.Struct({
  id: CredentialId,
  deleted: Schema.Boolean,
});
export type CredentialDeleteResult = typeof CredentialDeleteResult.Type;

const CREDENTIAL_KEYCHAIN_FAILURE_MESSAGES = {
  not_found: "That credential no longer exists in the keychain.",
  missing_secret: "Enter a secret value when creating a credential or changing its type.",
  duplicate_name: "A credential with that name already exists in the keychain.",
  store_failed: "Could not access the credential keychain store.",
  invalid_input: "Credential details are not valid.",
} as const;

const CredentialKeychainFailureReason = Schema.Literals(
  Object.keys(CREDENTIAL_KEYCHAIN_FAILURE_MESSAGES) as Array<
    keyof typeof CREDENTIAL_KEYCHAIN_FAILURE_MESSAGES
  >,
);

export class CredentialKeychainError extends Schema.TaggedError<CredentialKeychainError>()(
  "CredentialKeychainError",
  {
    reason: CredentialKeychainFailureReason,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message(): string {
    return CREDENTIAL_KEYCHAIN_FAILURE_MESSAGES[this.reason];
  }
}
