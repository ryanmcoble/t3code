import type { CredentialId, SecretRequestAnswerInput } from "@t3tools/contracts";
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
  PlusIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { CredentialDialog } from "../settings/CredentialDialog";
import {
  credentialKindLabel,
  credentialSummarySubtitle,
} from "../settings/CredentialKeychainSettings";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { WorkLogRow } from "./WorkLog";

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
  const inputId = useId();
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
  const [selectedCredentialId, setSelectedCredentialId] = useState<string>("");
  const [newCredentialOpen, setNewCredentialOpen] = useState(false);
  const [secret, setSecret] = useState("");
  const [remember, setRemember] = useState(false);
  const [saveToKeychain, setSaveToKeychain] = useState(false);
  const [keychainName, setKeychainName] = useState(item.label);
  const toolsOnly = item.delivery !== "file";
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Enter and click can both submit before a render.
  const inFlight = useRef(false);

  const effectiveSelectedId =
    selectedCredentialId.length > 0 &&
    credentials.some((entry) => entry.id === selectedCredentialId)
      ? selectedCredentialId
      : (credentials[0]?.id ?? "");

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
      if (reply.type === "save" && reply.saveToKeychainName !== undefined) {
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
    const trimmedKeychainName = keychainName.trim();
    void send({
      type: "save",
      secret,
      ...(toolsOnly && remember ? { remember: true } : {}),
      ...(saveToKeychain && trimmedKeychainName.length > 0
        ? { saveToKeychainName: trimmedKeychainName }
        : {}),
    });
  };

  return (
    <>
      <form
        data-v2-item-type={item.type}
        className="flex min-w-0 flex-col gap-3 rounded-xl border border-border/60 bg-card p-4"
        onSubmit={onSubmit}
        autoComplete="off"
        onPointerDown={(event) => {
          if (!(event.target instanceof HTMLElement)) return;
          if (event.target.closest("input, button, select, a")) return;
          document.getElementById(inputId)?.focus();
        }}
      >
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={inputId} className="text-sm font-medium text-foreground">
            {item.label}
          </label>
          {item.reason.trim() ? (
            <p className="text-sm text-muted-foreground">{item.reason}</p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/60 bg-muted/30 px-2.5 py-2">
          <KeyRoundIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          {credentials.length > 0 ? (
            <>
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
                {credentials.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name} ({credentialKindLabel(entry.kind)} ·{" "}
                    {credentialSummarySubtitle(entry)})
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
            </>
          ) : (
            <span className="min-w-0 flex-1 text-xs text-muted-foreground">
              Save a reusable username/password, token, or OAuth client to your keychain.
            </span>
          )}
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={submitting}
            onClick={() => setNewCredentialOpen(true)}
          >
            <PlusIcon className="size-3" aria-hidden />
            New credential
          </Button>
        </div>

        <div className="flex min-w-0 items-center gap-2">
          <div className="min-w-0 flex-1">
            <Input
              id={inputId}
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
              aria-describedby={error !== null ? `${privacyId} ${errorId}` : privacyId}
              onChange={(event) => setSecret(event.currentTarget.value)}
            />
          </div>
          <Button type="submit" disabled={submitting || secret.trim().length === 0}>
            Save securely
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={saveToKeychain}
              disabled={submitting}
              onChange={(event) => setSaveToKeychain(event.currentTarget.checked)}
            />
            Save token to keychain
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

        {toolsOnly ? (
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
      {newCredentialOpen ? (
        <CredentialDialog
          environmentId={props.environmentId}
          defaultName={item.label}
          defaultNotes={item.reason}
          onSaved={(saved) => {
            credentialsQuery.refresh();
            setSelectedCredentialId(saved.id);
            void send({ type: "use_credential", credentialId: saved.id });
          }}
          onClose={() => setNewCredentialOpen(false)}
        />
      ) : null}
    </>
  );
}
