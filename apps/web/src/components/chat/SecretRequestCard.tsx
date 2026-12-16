import type {
  CredentialId,
  CredentialKind,
  CredentialUpsertInput,
  SecretRequestAnswerInput,
} from "@t3tools/contracts";
import { pipe } from "effect/Function";
import {
  SECRET_REQUEST_DEFAULT_PLACEHOLDER,
  secretRequestAnswerInput,
  secretRequestDisplay,
  secretRequestFailureMessage,
  secretRequestPrivacyNote,
  type SecretRequestItem,
} from "@t3tools/client-runtime/secret-request";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts";
import {
  CheckIcon,
  KeyRoundIcon,
  LockIcon,
  MinusIcon,
  ShieldCheckIcon,
  UserRoundIcon,
} from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  credentialKindLabel,
  credentialSummarySubtitle,
} from "../settings/CredentialKeychainSettings";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { WorkLogRow } from "./WorkLog";

const INLINE_CREDENTIAL_KINDS: ReadonlyArray<{
  readonly kind: CredentialKind;
  readonly label: string;
}> = [
  { kind: "token", label: "Access token" },
  { kind: "password", label: "Username & password" },
  { kind: "oauth_client", label: "Client ID & secret" },
];

export function SecretRequestCard(props: {
  readonly environmentId: EnvironmentId;
  readonly item: SecretRequestItem;
  readonly visibility: OrchestrationV2ProjectedTurnItem["visibility"];
}) {
  const { item } = props;
  const display = secretRequestDisplay(item, props.visibility);
  if (display.kind === "answered" || display.kind === "pending-elsewhere") {
    const Icon =
      display.kind === "pending-elsewhere"
        ? LockIcon
        : display.outcome === "saved"
          ? CheckIcon
          : MinusIcon;
    return (
      <WorkLogRow
        data-v2-item-type={item.type}
        icon={<Icon className="size-3.5 text-icon-muted" aria-hidden />}
        label={
          <>
            {item.label} · {display.label}
          </>
        }
      />
    );
  }
  return <PendingSecretRequestForm environmentId={props.environmentId} item={item} />;
}

function PendingSecretRequestForm(props: {
  readonly environmentId: EnvironmentId;
  readonly item: SecretRequestItem;
}) {
  const { item } = props;
  const primaryInputId = useId();
  const passwordInputId = useId();
  const clientSecretInputId = useId();
  const tokenUrlInputId = useId();
  const hostInputId = useId();
  const keychainSelectId = useId();
  const keychainNameId = useId();
  const errorId = useId();
  const privacyId = useId();
  const answer = useAtomCommand(serverEnvironment.answerSecretRequest, {
    label: "answer secret request",
    // The failure cause holds the request; keep it out of the console.
    reportFailure: false,
    reportDefect: false,
  });
  const credentialsQuery = useEnvironmentQuery(
    serverEnvironment.credentialsList({ environmentId: props.environmentId, input: {} }),
  );
  const credentials = credentialsQuery.data?.credentials ?? [];

  const [kind, setKind] = useState<CredentialKind>(item.credentialKind ?? "token");
  const [selectedCredentialId, setSelectedCredentialId] = useState<string>(item.credentialId ?? "");
  const [secret, setSecret] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [tokenUrl, setTokenUrl] = useState("");
  const [host, setHost] = useState(item.host ?? "");
  const [remember, setRemember] = useState(false);
  const [saveToKeychain, setSaveToKeychain] = useState(item.credentialKind !== undefined);
  const [keychainName, setKeychainName] = useState(item.label);
  const toolsOnly = item.delivery !== "file";
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Enter and click can both submit before a render.
  const inFlight = useRef(false);

  const prioritizedCredentials =
    item.credentialKind === undefined
      ? credentials
      : [
          ...credentials.filter((entry) => entry.kind === item.credentialKind),
          ...credentials.filter((entry) => entry.kind !== item.credentialKind),
        ];

  const effectiveSelectedId =
    selectedCredentialId.length > 0 &&
    prioritizedCredentials.some((entry) => entry.id === selectedCredentialId)
      ? selectedCredentialId
      : (prioritizedCredentials[0]?.id ?? "");

  const canSubmit = (() => {
    if (saveToKeychain && keychainName.trim().length === 0) return false;
    if (kind === "token") return secret.trim().length > 0;
    if (kind === "password") return username.trim().length > 0 && password.trim().length > 0;
    return clientId.trim().length > 0 && clientSecret.trim().length > 0;
  })();

  const send = async (reply: SecretRequestAnswerInput["answer"]) => {
    const input = secretRequestAnswerInput(item, reply);
    if (input === null || inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    const result = await answer({ environmentId: props.environmentId, input }).finally(() => {
      inFlight.current = false;
      setSubmitting(false);
    });
    if (result._tag === "Success") {
      setSecret("");
      setPassword("");
      setClientSecret("");
      if (
        (reply.type === "save" && reply.saveToKeychainName !== undefined) ||
        (reply.type === "save_credential" && reply.saveToKeychain === true)
      ) {
        credentialsQuery.refresh();
      }
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      pipe(squashAtomCommandFailure(result), secretRequestFailureMessage, setError);
    }
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const resolvedName = keychainName.trim() || item.label;
    const normalizedHost = host.trim().length > 0 ? host.trim() : null;

    if (kind === "token") {
      void send({
        type: "save",
        secret,
        ...(toolsOnly && remember ? { remember: true } : {}),
        ...(saveToKeychain ? { saveToKeychainName: resolvedName } : {}),
      });
      return;
    }

    const credential: CredentialUpsertInput =
      kind === "password"
        ? {
            kind: "password",
            name: resolvedName,
            host: normalizedHost,
            username: username.trim(),
            password: password.trim(),
          }
        : {
            kind: "oauth_client",
            name: resolvedName,
            host: normalizedHost,
            clientId: clientId.trim(),
            clientSecret: clientSecret.trim(),
            tokenUrl: tokenUrl.trim().length > 0 ? tokenUrl.trim() : null,
          };

    void send({
      type: "save_credential",
      credential,
      saveToKeychain,
    });
  };

  const describedBy = error !== null ? `${privacyId} ${errorId}` : privacyId;

  return (
    <form
      data-v2-item-type={item.type}
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-border/60 bg-card p-4"
      onSubmit={onSubmit}
      autoComplete="off"
      onPointerDown={(event) => {
        if (!(event.target instanceof HTMLElement)) return;
        if (event.target.closest("input, button, select, a, label")) return;
        document.getElementById(primaryInputId)?.focus();
      }}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor={primaryInputId} className="text-sm font-medium text-foreground">
            {item.label}
          </label>
          <div
            className="inline-flex items-center rounded-md border border-border/70 bg-muted/40 p-0.5"
            role="radiogroup"
            aria-label="Credential type"
          >
            {INLINE_CREDENTIAL_KINDS.map((option) => {
              const selected = kind === option.kind;
              const Icon =
                option.kind === "password"
                  ? UserRoundIcon
                  : option.kind === "token"
                    ? KeyRoundIcon
                    : ShieldCheckIcon;
              return (
                <button
                  key={option.kind}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={submitting}
                  onClick={() => {
                    setKind(option.kind);
                    setError(null);
                  }}
                  className={`inline-flex items-center gap-1 rounded-sm px-2 py-0.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset ${
                    selected
                      ? "bg-background font-medium text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <Icon className="size-3 shrink-0" aria-hidden />
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>
        {item.reason.trim() ? <p className="text-sm text-muted-foreground">{item.reason}</p> : null}
      </div>

      {prioritizedCredentials.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/60 bg-muted/30 px-2.5 py-2">
          <KeyRoundIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <label htmlFor={keychainSelectId} className="sr-only">
            Saved keychain credential
          </label>
          <select
            id={keychainSelectId}
            value={effectiveSelectedId}
            disabled={submitting}
            onChange={(event) => setSelectedCredentialId(event.currentTarget.value)}
            className="h-7 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            {prioritizedCredentials.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name} ({credentialKindLabel(entry.kind)} · {credentialSummarySubtitle(entry)}
                )
              </option>
            ))}
          </select>
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={submitting || effectiveSelectedId.length === 0}
            onClick={() =>
              void send({
                type: "use_credential",
                credentialId: effectiveSelectedId as CredentialId,
              })
            }
          >
            Use from keychain
          </Button>
        </div>
      ) : null}

      {kind === "token" ? (
        <div className="flex min-w-0 items-center gap-2">
          <div className="min-w-0 flex-1">
            <Input
              id={primaryInputId}
              // Password fields prompt to save credentials; this secret is not a login.
              type="text"
              className="[-webkit-text-security:disc]"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              data-1p-ignore
              data-lpignore="true"
              data-bwignore
              placeholder={item.placeholder ?? SECRET_REQUEST_DEFAULT_PLACEHOLDER}
              value={secret}
              disabled={submitting}
              aria-invalid={error !== null || undefined}
              aria-describedby={describedBy}
              onChange={(event) => setSecret(event.currentTarget.value)}
            />
          </div>
          <Button type="submit" disabled={submitting || !canSubmit}>
            Save securely
          </Button>
        </div>
      ) : null}

      {kind === "password" ? (
        <div className="grid gap-2">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Input
              id={primaryInputId}
              type="text"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder="Email or username"
              value={username}
              disabled={submitting}
              aria-label="Email or username"
              aria-invalid={error !== null || undefined}
              aria-describedby={describedBy}
              onChange={(event) => setUsername(event.currentTarget.value)}
            />
            <Input
              id={passwordInputId}
              type="text"
              className="[-webkit-text-security:disc]"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              data-1p-ignore
              data-lpignore="true"
              data-bwignore
              placeholder="Password"
              value={password}
              disabled={submitting}
              aria-label="Password"
              aria-invalid={error !== null || undefined}
              aria-describedby={describedBy}
              onChange={(event) => setPassword(event.currentTarget.value)}
            />
          </div>
          <div className="flex min-w-0 items-center gap-2">
            <div className="min-w-0 flex-1">
              <Input
                id={hostInputId}
                size="sm"
                type="text"
                autoComplete="off"
                spellCheck={false}
                placeholder="Host or URL (optional, e.g. staging.example.com)"
                value={host}
                disabled={submitting}
                aria-label="Host or URL"
                onChange={(event) => setHost(event.currentTarget.value)}
              />
            </div>
            <Button type="submit" disabled={submitting || !canSubmit}>
              Save securely
            </Button>
          </div>
        </div>
      ) : null}

      {kind === "oauth_client" ? (
        <div className="grid gap-2">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Input
              id={primaryInputId}
              type="text"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder="Client ID"
              value={clientId}
              disabled={submitting}
              aria-label="Client ID"
              aria-invalid={error !== null || undefined}
              aria-describedby={describedBy}
              onChange={(event) => setClientId(event.currentTarget.value)}
            />
            <Input
              id={clientSecretInputId}
              type="text"
              className="[-webkit-text-security:disc]"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              data-1p-ignore
              data-lpignore="true"
              data-bwignore
              placeholder="Client secret"
              value={clientSecret}
              disabled={submitting}
              aria-label="Client secret"
              aria-invalid={error !== null || undefined}
              aria-describedby={describedBy}
              onChange={(event) => setClientSecret(event.currentTarget.value)}
            />
          </div>
          <div className="flex min-w-0 items-center gap-2">
            <div className="min-w-0 flex-1">
              <Input
                id={tokenUrlInputId}
                size="sm"
                type="text"
                autoComplete="off"
                spellCheck={false}
                placeholder="Token URL (optional, e.g. https://auth.example.com/oauth/token)"
                value={tokenUrl}
                disabled={submitting}
                aria-label="Token URL"
                onChange={(event) => setTokenUrl(event.currentTarget.value)}
              />
            </div>
            <Button type="submit" disabled={submitting || !canSubmit}>
              Save securely
            </Button>
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={saveToKeychain}
            disabled={submitting}
            onChange={(event) => setSaveToKeychain(event.currentTarget.checked)}
          />
          Save to keychain for reuse across threads
        </label>
        {saveToKeychain ? (
          <div className="min-w-44 flex-1">
            <label htmlFor={keychainNameId} className="sr-only">
              Keychain credential name
            </label>
            <Input
              id={keychainNameId}
              size="sm"
              placeholder="Keychain name"
              value={keychainName}
              disabled={submitting}
              onChange={(event) => setKeychainName(event.currentTarget.value)}
            />
          </div>
        ) : null}
      </div>

      {toolsOnly && kind === "token" ? (
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={remember}
              disabled={submitting}
              onChange={(event) => setRemember(event.currentTarget.checked)}
            />
            Remember for matching requests in this project
          </label>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={submitting}
            onClick={() => void send({ type: "reuse" })}
          >
            Use saved credential
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={submitting}
            onClick={() => void send({ type: "forget" })}
          >
            Forget saved credential
          </Button>
        </div>
      ) : null}

      {error !== null ? (
        <p id={errorId} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex min-w-0 items-center justify-between gap-2">
        <p
          id={privacyId}
          className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
        >
          <ShieldCheckIcon className="size-3.5 shrink-0" aria-hidden />
          {secretRequestPrivacyNote(item)}
        </p>
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          disabled={submitting}
          onClick={() => void send({ type: "decline" })}
        >
          Decline
        </Button>
      </div>
    </form>
  );
}
