import type { RemoteCredential } from "../lib/remote-connection";
import { cn } from "../lib/cn";
import { btn } from "../lib/ui";

export const FIELD_CLASS =
  "mb-1 flex min-w-0 flex-col gap-2 text-ui text-muted";

type RemoteConnectionFieldsProps = {
  readonly address: string;
  readonly credential: RemoteCredential;
  readonly secret: string;
  readonly hasSavedKey: boolean;
  readonly isDisabled: boolean;
  readonly onAddressChange: (address: string) => void;
  readonly onCredentialChange: (credential: RemoteCredential) => void;
  readonly onSecretChange: (secret: string) => void;
};

export function RemoteConnectionFields({
  address,
  credential,
  secret,
  hasSavedKey,
  isDisabled,
  onAddressChange,
  onCredentialChange,
  onSecretChange,
}: RemoteConnectionFieldsProps) {
  const isPassword = credential === "password";

  function handleCredentialToggle() {
    onSecretChange("");
    onCredentialChange(isPassword ? "key" : "password");
  }

  return (
    <div className="grid grid-cols-1 gap-2">
      <label className={FIELD_CLASS}>
        Server address
        <input
          type="text"
          inputMode="url"
          name="remoteApiUrl"
          autoComplete="off"
          spellCheck={false}
          disabled={isDisabled}
          placeholder="rescore.example.com"
          value={address}
          onChange={(event) => onAddressChange(event.target.value)}
        />
      </label>
      <label className={FIELD_CLASS}>
        {isPassword ? "Password" : "Device key"}
        <input
          type="password"
          name={isPassword ? "remotePassword" : "remoteApiKey"}
          autoComplete="off"
          spellCheck={false}
          disabled={isDisabled}
          placeholder={
            hasSavedKey ? "Leave blank to keep the saved sign-in" : undefined
          }
          value={secret}
          onChange={(event) => onSecretChange(event.target.value)}
        />
      </label>
      <p className="m-0 text-xs text-pretty text-muted">
        {isPassword ? (
          <>
            Set it on a server with{" "}
            <code>npx tsx scripts/server.ts password</code>. If a PC hosts the
            catalogue, use a device key from its Settings.
          </>
        ) : (
          "Pairing a device on the PC or server that hosts the catalogue shows its key once."
        )}
      </p>
      <button
        type="button"
        className={cn(
          btn("ghost", "small"),
          "-ml-3 justify-self-start underline underline-offset-4",
        )}
        disabled={isDisabled}
        onClick={handleCredentialToggle}
      >
        {isPassword ? "Use a device key instead" : "Use the password instead"}
      </button>
    </div>
  );
}
