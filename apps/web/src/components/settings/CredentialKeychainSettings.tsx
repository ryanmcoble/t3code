import type { CredentialKind, CredentialSummary } from "@t3tools/contracts";
import { KeyRoundIcon, PlusIcon, ShieldCheckIcon, UserRoundIcon } from "lucide-react";
import { useState } from "react";

import type { EnvironmentPresentation } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentSessionState } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { CredentialDialog } from "./CredentialDialog";
import {
  classifyProviderEnvironmentAccess,
  resolveRemoteOperateAccess,
} from "./ProviderSettingsPanel.logic";
import { searchableSetting } from "./settingsSearch";
import { SettingsRow, SettingsSection } from "./settingsLayout";

export function credentialKindLabel(kind: CredentialKind): string {
  switch (kind) {
    case "password":
      return "Username & password";
    case "token":
      return "Access token";
    case "oauth_client":
      return "Client ID & secret";
  }
}

export function credentialSummarySubtitle(entry: CredentialSummary): string {
  const parts: Array<string> = [];
  if (entry.kind === "password" && entry.username !== null) {
    parts.push(entry.username);
  } else if (entry.kind === "oauth_client" && entry.clientId !== null) {
    parts.push(`Client ID: ${entry.clientId}`);
  } else if (entry.kind === "token" && entry.headerName !== null) {
    parts.push(entry.prefix !== null ? `${entry.headerName} (${entry.prefix})` : entry.headerName);
  }
  if (entry.host !== null) {
    parts.push(entry.host);
  }
  if (entry.notes !== null) {
    parts.push(entry.notes);
  }
  return parts.length > 0 ? parts.join(" · ") : credentialKindLabel(entry.kind);
}

export function EnvironmentCredentialKeychain({
  environment,
  projectScoped,
}: {
  readonly environment: EnvironmentPresentation;
  readonly projectScoped: boolean;
}) {
  const environmentId = environment.environmentId;
  const sessionState = useEnvironmentSessionState(environmentId);
  const access = classifyProviderEnvironmentAccess({
    connectionPhase: environment.connection.phase,
    hasServerConfig: environment.serverConfig !== null,
    operateAccess: resolveRemoteOperateAccess({
      session: sessionState.data,
      isPending: sessionState.isPending,
      hasError: sessionState.hasError,
    }),
  });
  const readOnly = access.kind !== "editable" || projectScoped;
  const listQuery = useEnvironmentQuery(
    serverEnvironment.credentialsList({ environmentId, input: {} }),
  );
  const removeCredential = useAtomCommand(serverEnvironment.deleteCredential, {
    label: "delete keychain credential",
  });
  const [dialog, setDialog] = useState<
    null | { readonly mode: "add" } | { readonly mode: "edit"; readonly entry: CredentialSummary }
  >(null);

  const credentials = listQuery.data?.credentials ?? [];

  return (
    <>
      <SettingsSection
        {...searchableSetting("credential-keychain")}
        headerAction={
          !readOnly ? (
            <Button size="xs" variant="outline" onClick={() => setDialog({ mode: "add" })}>
              <PlusIcon className="size-3" aria-hidden />
              Add credential
            </Button>
          ) : null
        }
      >
        {projectScoped ? (
          <p className="px-4 pt-3 text-xs text-muted-foreground">
            Environment-wide keychain. Select an environment to add or edit credentials.
          </p>
        ) : null}
        {listQuery.error !== null ? (
          <SettingsRow
            title="Could not load keychain credentials."
            description={listQuery.error}
            control={
              <Button size="xs" variant="outline" onClick={() => listQuery.refresh()}>
                Retry
              </Button>
            }
          />
        ) : listQuery.isPending && listQuery.data === null ? (
          <SettingsRow
            title="Loading keychain credentials..."
            description="Reading saved credential metadata from this environment."
          />
        ) : credentials.length === 0 ? (
          <SettingsRow
            title="No saved credentials yet."
            description="Save a username and password, access token, or OAuth client once, then reuse it across all threads and agent harnesses when asked for a secret."
          />
        ) : (
          credentials.map((entry) => {
            const Icon =
              entry.kind === "password"
                ? UserRoundIcon
                : entry.kind === "token"
                  ? KeyRoundIcon
                  : ShieldCheckIcon;
            return (
              <SettingsRow
                key={entry.id}
                title={
                  <span className="flex min-w-0 flex-wrap items-center gap-2">
                    <Icon className="size-4 shrink-0 text-foreground/80" aria-hidden />
                    <span className="min-w-0 wrap-anywhere">{entry.name}</span>
                    <Badge variant="outline">{credentialKindLabel(entry.kind)}</Badge>
                  </span>
                }
                description={credentialSummarySubtitle(entry)}
                control={
                  !readOnly ? (
                    <div className="flex items-center gap-1">
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => setDialog({ mode: "edit", entry })}
                      >
                        Edit
                      </Button>
                      <RemoveCredentialButton
                        name={entry.name}
                        onConfirm={() => {
                          void removeCredential({
                            environmentId,
                            input: { id: entry.id },
                          }).then(() => {
                            listQuery.refresh();
                          });
                        }}
                      />
                    </div>
                  ) : null
                }
              />
            );
          })
        )}
      </SettingsSection>
      {dialog !== null && !readOnly ? (
        <CredentialDialog
          environmentId={environmentId}
          environmentLabel={environment.label}
          {...(dialog.mode === "edit" ? { existing: dialog.entry } : {})}
          onSaved={() => {
            listQuery.refresh();
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </>
  );
}

function RemoveCredentialButton({
  name,
  onConfirm,
}: {
  readonly name: string;
  readonly onConfirm: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="xs" variant="ghost" onClick={() => setOpen(true)}>
        Remove
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently deletes the stored secret from this environment's keychain. Existing
              threads that already used it are unaffected.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                setOpen(false);
                onConfirm();
              }}
            >
              Remove credential
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
