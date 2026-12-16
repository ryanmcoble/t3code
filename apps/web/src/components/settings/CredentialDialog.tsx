import type {
  CredentialKind,
  CredentialSummary,
  CredentialUpsertInput,
  EnvironmentId,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { EyeIcon, EyeOffIcon, KeyRoundIcon, ShieldCheckIcon, UserRoundIcon } from "lucide-react";
import { useId, useState, type FormEvent } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

const CREDENTIAL_KIND_OPTIONS: ReadonlyArray<{
  readonly kind: CredentialKind;
  readonly label: string;
  readonly hint: string;
}> = [
  {
    kind: "password",
    label: "Username & password",
    hint: "Email or username paired with a password",
  },
  {
    kind: "token",
    label: "Access token",
    hint: "API key, PAT, or bearer token",
  },
  {
    kind: "oauth_client",
    label: "Client ID & secret",
    hint: "OAuth or service client credentials",
  },
];

function extractCredentialErrorMessage(failure: unknown): string {
  if (
    typeof failure === "object" &&
    failure !== null &&
    "_tag" in failure &&
    (failure._tag === "CredentialKeychainError" ||
      failure._tag === "EnvironmentAuthorizationError") &&
    "message" in failure &&
    typeof failure.message === "string" &&
    failure.message.trim().length > 0
  ) {
    return failure.message;
  }
  return "Could not save the credential. Try again.";
}

function toNullable(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function CredentialDialog({
  environmentId,
  environmentLabel,
  existing,
  defaultName,
  defaultNotes,
  onSaved,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel?: string;
  readonly existing?: CredentialSummary;
  readonly defaultName?: string;
  readonly defaultNotes?: string;
  readonly onSaved: (saved: CredentialSummary) => void;
  readonly onClose: () => void;
}) {
  const formId = useId();
  const [kind, setKind] = useState<CredentialKind>(existing?.kind ?? "token");
  const [name, setName] = useState(existing?.name ?? defaultName ?? "");
  const [host, setHost] = useState(existing?.host ?? "");
  const [notes, setNotes] = useState(existing?.notes ?? defaultNotes ?? "");
  const [username, setUsername] = useState(existing?.username ?? "");
  const [password, setPassword] = useState("");
  const [token, setToken] = useState("");
  const [headerName, setHeaderName] = useState(existing?.headerName ?? "");
  const [prefix, setPrefix] = useState(existing?.prefix ?? "");
  const [clientId, setClientId] = useState(existing?.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [tokenUrl, setTokenUrl] = useState(existing?.tokenUrl ?? "");
  const [scopes, setScopes] = useState(existing?.scopes ?? "");
  const [revealSecret, setRevealSecret] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const upsert = useAtomCommand(serverEnvironment.upsertCredential, {
    label: "save keychain credential",
    reportFailure: false,
    reportDefect: false,
  });

  const isEditingSameKind = existing !== undefined && existing.kind === kind;
  const requiresSecret = !isEditingSameKind;

  const canSubmit = (() => {
    if (name.trim().length === 0) return false;
    if (kind === "password") {
      if (username.trim().length === 0) return false;
      if (requiresSecret && password.trim().length === 0) return false;
      return true;
    }
    if (kind === "token") {
      if (requiresSecret && token.trim().length === 0) return false;
      return true;
    }
    if (clientId.trim().length === 0) return false;
    if (requiresSecret && clientSecret.trim().length === 0) return false;
    return true;
  })();

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit || submitting) return;
    setSubmitting(true);
    setError(null);

    const base = {
      ...(existing !== undefined ? { id: existing.id } : {}),
      name: name.trim(),
      host: toNullable(host),
      notes: toNullable(notes),
    };

    const input: CredentialUpsertInput =
      kind === "password"
        ? {
            ...base,
            kind: "password",
            username: username.trim(),
            ...(password.trim().length > 0 ? { password: password.trim() } : {}),
          }
        : kind === "token"
          ? {
              ...base,
              kind: "token",
              ...(token.trim().length > 0 ? { token: token.trim() } : {}),
              headerName: toNullable(headerName),
              prefix: toNullable(prefix),
            }
          : {
              ...base,
              kind: "oauth_client",
              clientId: clientId.trim(),
              ...(clientSecret.trim().length > 0 ? { clientSecret: clientSecret.trim() } : {}),
              tokenUrl: toNullable(tokenUrl),
              scopes: toNullable(scopes),
            };

    const result = await upsert({ environmentId, input }).finally(() => {
      setSubmitting(false);
    });
    if (result._tag === "Success") {
      onSaved(result.value);
      onClose();
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      setError(extractCredentialErrorMessage(squashAtomCommandFailure(result)));
    }
  };

  const secretInputClassName = revealSecret ? undefined : "[-webkit-text-security:disc]";

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !submitting) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {existing ? `Edit ${existing.name}` : "Add credential to keychain"}
          </DialogTitle>
          <DialogDescription>
            Stored privately{environmentLabel ? ` on ${environmentLabel}` : ""} with owner-only file
            permissions and reusable across all threads and agent harnesses.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="grid gap-4"
            autoComplete="off"
            onSubmit={(event) => void handleSubmit(event)}
          >
            <div className="grid gap-1.5">
              <Label>Credential type</Label>
              <div
                className="grid grid-cols-3 gap-1.5"
                role="radiogroup"
                aria-label="Credential type"
              >
                {CREDENTIAL_KIND_OPTIONS.map((option) => {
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
                      className={`flex flex-col items-start gap-1 rounded-lg border px-2.5 py-2 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset ${
                        selected
                          ? "border-primary bg-primary/10 text-foreground"
                          : "border-border bg-background text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                      }`}
                    >
                      <span className="flex items-center gap-1.5 font-medium">
                        <Icon className="size-3.5 shrink-0" aria-hidden />
                        {option.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor={`${formId}-name`}>Name</Label>
                <Input
                  id={`${formId}-name`}
                  placeholder="GitHub PAT or Staging Login"
                  value={name}
                  disabled={submitting}
                  maxLength={100}
                  autoFocus
                  onChange={(event) => setName(event.currentTarget.value)}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={`${formId}-host`}>Host or service (optional)</Label>
                <Input
                  id={`${formId}-host`}
                  placeholder="api.github.com"
                  value={host}
                  disabled={submitting}
                  spellCheck={false}
                  onChange={(event) => setHost(event.currentTarget.value)}
                />
              </div>
            </div>

            {kind === "password" ? (
              <div className="grid gap-3">
                <div className="grid gap-1.5">
                  <Label htmlFor={`${formId}-username`}>Email or username</Label>
                  <Input
                    id={`${formId}-username`}
                    placeholder="you@example.com"
                    value={username}
                    disabled={submitting}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => setUsername(event.currentTarget.value)}
                  />
                </div>
                <div className="grid gap-1.5">
                  <div className="flex items-center justify-between">
                    <Label htmlFor={`${formId}-password`}>Password</Label>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => setRevealSecret((prev) => !prev)}
                    >
                      {revealSecret ? (
                        <>
                          <EyeOffIcon className="size-3" aria-hidden />
                          Hide
                        </>
                      ) : (
                        <>
                          <EyeIcon className="size-3" aria-hidden />
                          Show
                        </>
                      )}
                    </Button>
                  </div>
                  <Input
                    id={`${formId}-password`}
                    type="text"
                    className={secretInputClassName}
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    data-1p-ignore
                    data-lpignore="true"
                    data-bwignore
                    placeholder={
                      requiresSecret ? "Enter password" : "Leave blank to keep saved password"
                    }
                    value={password}
                    disabled={submitting}
                    onChange={(event) => setPassword(event.currentTarget.value)}
                  />
                </div>
              </div>
            ) : null}

            {kind === "token" ? (
              <div className="grid gap-3">
                <div className="grid gap-1.5">
                  <div className="flex items-center justify-between">
                    <Label htmlFor={`${formId}-token`}>Access token or API key</Label>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => setRevealSecret((prev) => !prev)}
                    >
                      {revealSecret ? (
                        <>
                          <EyeOffIcon className="size-3" aria-hidden />
                          Hide
                        </>
                      ) : (
                        <>
                          <EyeIcon className="size-3" aria-hidden />
                          Show
                        </>
                      )}
                    </Button>
                  </div>
                  <Input
                    id={`${formId}-token`}
                    type="text"
                    className={secretInputClassName}
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    data-1p-ignore
                    data-lpignore="true"
                    data-bwignore
                    placeholder={requiresSecret ? "Paste token" : "Leave blank to keep saved token"}
                    value={token}
                    disabled={submitting}
                    onChange={(event) => setToken(event.currentTarget.value)}
                  />
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="grid gap-1.5">
                    <Label htmlFor={`${formId}-header`}>Header name (optional)</Label>
                    <Input
                      id={`${formId}-header`}
                      placeholder="Authorization"
                      value={headerName}
                      disabled={submitting}
                      spellCheck={false}
                      onChange={(event) => setHeaderName(event.currentTarget.value)}
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor={`${formId}-prefix`}>Scheme prefix (optional)</Label>
                    <Input
                      id={`${formId}-prefix`}
                      placeholder="Bearer"
                      value={prefix}
                      disabled={submitting}
                      spellCheck={false}
                      onChange={(event) => setPrefix(event.currentTarget.value)}
                    />
                  </div>
                </div>
              </div>
            ) : null}

            {kind === "oauth_client" ? (
              <div className="grid gap-3">
                <div className="grid gap-1.5">
                  <Label htmlFor={`${formId}-client-id`}>Client ID</Label>
                  <Input
                    id={`${formId}-client-id`}
                    placeholder="client_123456"
                    value={clientId}
                    disabled={submitting}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => setClientId(event.currentTarget.value)}
                  />
                </div>
                <div className="grid gap-1.5">
                  <div className="flex items-center justify-between">
                    <Label htmlFor={`${formId}-client-secret`}>Client secret</Label>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => setRevealSecret((prev) => !prev)}
                    >
                      {revealSecret ? (
                        <>
                          <EyeOffIcon className="size-3" aria-hidden />
                          Hide
                        </>
                      ) : (
                        <>
                          <EyeIcon className="size-3" aria-hidden />
                          Show
                        </>
                      )}
                    </Button>
                  </div>
                  <Input
                    id={`${formId}-client-secret`}
                    type="text"
                    className={secretInputClassName}
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    data-1p-ignore
                    data-lpignore="true"
                    data-bwignore
                    placeholder={
                      requiresSecret
                        ? "Paste client secret"
                        : "Leave blank to keep saved client secret"
                    }
                    value={clientSecret}
                    disabled={submitting}
                    onChange={(event) => setClientSecret(event.currentTarget.value)}
                  />
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="grid gap-1.5">
                    <Label htmlFor={`${formId}-token-url`}>Token URL (optional)</Label>
                    <Input
                      id={`${formId}-token-url`}
                      placeholder="https://auth.example.com/oauth/token"
                      value={tokenUrl}
                      disabled={submitting}
                      spellCheck={false}
                      onChange={(event) => setTokenUrl(event.currentTarget.value)}
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor={`${formId}-scopes`}>Scopes (optional)</Label>
                    <Input
                      id={`${formId}-scopes`}
                      placeholder="read:api write:api"
                      value={scopes}
                      disabled={submitting}
                      spellCheck={false}
                      onChange={(event) => setScopes(event.currentTarget.value)}
                    />
                  </div>
                </div>
              </div>
            ) : null}

            <div className="grid gap-1.5">
              <Label htmlFor={`${formId}-notes`}>Notes (optional)</Label>
              <Input
                id={`${formId}-notes`}
                placeholder="What agents should use this credential for"
                value={notes}
                disabled={submitting}
                onChange={(event) => setNotes(event.currentTarget.value)}
              />
            </div>

            {error !== null ? (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            ) : null}
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" disabled={submitting} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} disabled={submitting || !canSubmit}>
            {existing ? "Save changes" : "Save to keychain"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
