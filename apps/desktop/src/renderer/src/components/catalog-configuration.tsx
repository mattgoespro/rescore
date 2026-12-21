import { useState } from "react";
import type { Settings } from "../../../shared/settings";
import mark from "../assets/rescore-mark.png";
import { cn } from "../lib/cn";
import { errorMessage } from "../lib/error-message";
import {
  resolveRemoteConnection,
  type RemoteCredential,
} from "../lib/remote-connection";
import { btn, pageTitleClass } from "../lib/ui";
import { RemoteConnectionFields } from "./remote-connection-fields";

type CatalogConfigurationProps = {
  readonly settings: Settings;
  readonly onSave: (patch: Partial<Settings>) => Promise<void>;
};

/**
 * Stands in for the whole app, navigation included, because every view needs
 * a catalogue. Saving a connection replaces it.
 */
export function CatalogConfiguration({
  settings,
  onSave,
}: CatalogConfigurationProps) {
  const [address, setAddress] = useState(settings.remoteApiUrl);
  const [credential, setCredential] = useState<RemoteCredential>("password");
  const [secret, setSecret] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState("");

  async function save(
    readPatch: () => Promise<Partial<Settings>>,
  ): Promise<void> {
    if (isSaving) {
      return;
    }
    setError("");
    setIsSaving(true);
    try {
      await onSave(await readPatch());
    } catch (cause) {
      setError(errorMessage(cause, "Could not save the connection."));
    } finally {
      setIsSaving(false);
    }
  }

  function connect(): void {
    void save(async () => ({
      catalogSource: "remote",
      ...(await resolveRemoteConnection({
        address,
        credential,
        secret,
        saved: settings,
        signIn: window.api.signIn,
      })),
    }));
  }

  return (
    <div className="grid h-full grid-rows-[48px_1fr] bg-canvas">
      <header className="flex h-12 items-center border-b border-line pl-4 app-drag">
        <img
          src={mark}
          alt="Rescore"
          width={24}
          height={24}
          className="size-6 select-none"
          draggable={false}
        />
      </header>
      <main className="flex min-h-0 overflow-auto p-8">
        <form
          aria-labelledby="catalog-configuration-title"
          className="m-auto flex w-100 max-w-full flex-col gap-5 text-ui leading-copy"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            connect();
          }}
        >
          <div className="flex flex-col gap-2">
            <h1 id="catalog-configuration-title" className={pageTitleClass}>
              Catalogue configuration
            </h1>
            <p className="m-0 text-pretty text-muted">
              Connect to the Rescore API that hosts your catalogue and library,
              with the password set on that server.
            </p>
          </div>
          <RemoteConnectionFields
            address={address}
            credential={credential}
            secret={secret}
            hasSavedKey={false}
            isDisabled={isSaving}
            onAddressChange={setAddress}
            onCredentialChange={setCredential}
            onSecretChange={setSecret}
          />
          <p role="alert" className="m-0 text-xs text-danger-fg empty:hidden">
            {error}
          </p>
          <div className="flex flex-col gap-2">
            <button
              type="submit"
              className={btn("primary")}
              disabled={isSaving}
              aria-busy={isSaving}
            >
              {isSaving ? "Connecting…" : "Connect"}
            </button>
            <button
              type="button"
              className={cn(btn("ghost"), "underline underline-offset-4")}
              disabled={isSaving}
              onClick={() =>
                void save(async () => ({ catalogSource: "this-pc" }))
              }
            >
              Use local API catalogue server
            </button>
          </div>
        </form>
      </main>
    </div>
  );
}
