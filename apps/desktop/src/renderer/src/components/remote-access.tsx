import { useEffect, useState, type JSX } from "react";
import type { CatalogSource, Settings } from "../../../shared/settings";
import type { DeviceList, PairingResult } from "@rescore/core/devices";
import { errorMessage } from "../lib/error-message";
import { cn } from "../lib/cn";
import { btn, segmentedCell, segmentedGroup } from "../lib/ui";
import {
  hasSavedKeyFor,
  resolveRemoteConnection,
  type RemoteCredential,
} from "../lib/remote-connection";
import { useNotify } from "./notifications";
import {
  FIELD_CLASS,
  RemoteConnectionFields,
} from "./remote-connection-fields";

const SOURCES: Array<{ value: CatalogSource; label: string }> = [
  { value: "this-pc", label: "This PC" },
  { value: "remote", label: "Remote API" },
];

const NOTE = "text-ui leading-copy text-pretty text-muted not-empty:mt-2";

/**
 * Where the catalogue comes from, and the PCs allowed to use this
 * PC's catalogue over the network.
 */
export default function RemoteAccess({
  settings,
  onSave,
}: {
  settings: Settings;
  onSave: (patch: Partial<Settings>) => Promise<void>;
}): JSX.Element {
  return (
    <>
      <Connection settings={settings} onSave={onSave} />
      {settings.catalogSource === "this-pc" ? <Devices /> : null}
    </>
  );
}

function Connection({
  settings,
  onSave,
}: {
  settings: Settings;
  onSave: (patch: Partial<Settings>) => Promise<void>;
}): JSX.Element {
  const notify = useNotify();
  const [source, setSource] = useState(settings.catalogSource);
  const [address, setAddress] = useState(settings.remoteApiUrl);
  const [credential, setCredential] = useState<RemoteCredential>("password");
  const [secret, setSecret] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => setSource(settings.catalogSource), [settings.catalogSource]);
  useEffect(() => setAddress(settings.remoteApiUrl), [settings.remoteApiUrl]);

  async function save(): Promise<void> {
    if (saving) return;
    setError("");
    setSaving(true);
    try {
      const connection =
        source === "remote"
          ? await resolveRemoteConnection({
              address,
              credential,
              secret,
              saved: settings,
              signIn: window.api.signIn,
            })
          : {};
      await onSave({ catalogSource: source, ...connection });
      setSecret("");
      notify({ tone: "success", message: "Catalogue connection saved." });
    } catch (cause) {
      setError(errorMessage(cause, "Could not save the connection."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      className="min-w-0 rounded-app border border-line bg-rail p-5"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h2 className="kicker">Catalogue connection</h2>
      <div
        className={cn(segmentedGroup("text"), "mt-2")}
        role="radiogroup"
        aria-label="Catalogue source"
      >
        {SOURCES.map((option, index) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={source === option.value}
            tabIndex={source === option.value ? 0 : -1}
            className={segmentedCell(source === option.value, "text")}
            onClick={() => setSource(option.value)}
            onKeyDown={(event) => {
              if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
              event.preventDefault();
              const next = SOURCES[(index + 1) % SOURCES.length]!;
              setSource(next.value);
              event.currentTarget.parentElement
                ?.querySelectorAll<HTMLButtonElement>("button")
                [SOURCES.indexOf(next)]?.focus();
            }}
          >
            {option.label}
          </button>
        ))}
      </div>
      <p className={NOTE}>
        {source === "this-pc"
          ? "Rescore uses the catalogue service on this PC."
          : "Rescore uses a catalogue API on another machine, such as a web server. Your library there is separate from this PC's."}
      </p>
      {source === "remote" ? (
        <div className="mt-3">
          <RemoteConnectionFields
            address={address}
            credential={credential}
            secret={secret}
            hasSavedKey={hasSavedKeyFor(address, settings)}
            isDisabled={saving}
            onAddressChange={setAddress}
            onCredentialChange={setCredential}
            onSecretChange={setSecret}
          />
        </div>
      ) : null}
      <p role="alert" className="text-xs text-danger-fg not-empty:mt-2">
        {error}
      </p>
      <button
        type="submit"
        className={cn(btn("primary", "small"), "mt-3")}
        disabled={saving}
        aria-busy={saving}
      >
        {saving ? "Saving…" : "Save connection"}
      </button>
    </form>
  );
}

function Devices(): JSX.Element {
  const notify = useNotify();
  const [list, setList] = useState<DeviceList | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [paired, setPaired] = useState<PairingResult | null>(null);

  useEffect(() => {
    let current = true;
    window.api.devices.list().then(
      (next) => {
        if (current) setList(next);
      },
      (cause: unknown) => {
        if (current)
          setError(errorMessage(cause, "Could not read paired devices."));
      },
    );
    return () => {
      current = false;
    };
  }, []);

  async function pair(): Promise<void> {
    if (busy || !name.trim()) return;
    setBusy(true);
    setError("");
    try {
      const result = await window.api.devices.pair(name.trim());
      setPaired(result);
      setName("");
      setList(await window.api.devices.list());
    } catch (cause) {
      setError(errorMessage(cause, "Could not pair the device."));
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string, deviceName: string): Promise<void> {
    if (!confirm(`Revoke ${deviceName}? It can no longer reach this PC.`))
      return;
    setBusy(true);
    setError("");
    try {
      await window.api.devices.revoke(id);
      if (paired?.device.id === id) setPaired(null);
      setList(await window.api.devices.list());
      notify({ tone: "success", message: `${deviceName} revoked.` });
    } catch (cause) {
      setError(errorMessage(cause, "Could not revoke the device."));
    } finally {
      setBusy(false);
    }
  }

  const network = list?.network;
  return (
    <div className="min-w-0 rounded-app border border-line bg-rail p-5">
      <h2 className="kicker">Paired devices</h2>
      <p className={NOTE}>
        {!network
          ? "Reading paired devices…"
          : network.port === 0
            ? "Network access is off (RESCORE_REMOTE_PORT is 0)."
            : network.listening
              ? `Paired devices connect on port ${network.port}. Windows Firewall must allow inbound TCP on that port.`
              : `Network access opens on port ${network.port} when you pair the first device.`}
      </p>
      {list?.devices.length ? (
        <ul className="m-0 mt-3 flex list-none flex-col gap-1.5 p-0">
          {list.devices.map((device) => (
            <li
              key={device.id}
              className="flex items-center justify-between gap-3 text-ui"
            >
              <span className="min-w-0 truncate">
                {device.name}
                <span className="text-muted">
                  {" "}
                  · paired {new Date(device.createdAt).toLocaleDateString()}
                </span>
              </span>
              <button
                type="button"
                className={btn("danger", "small")}
                disabled={busy}
                onClick={() => void revoke(device.id, device.name)}
              >
                Revoke
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <form
        className="mt-3 flex flex-wrap items-end gap-2"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void pair();
        }}
      >
        <label className={cn(FIELD_CLASS, "flex-1")}>
          Device name
          <input
            type="text"
            name="deviceName"
            autoComplete="off"
            maxLength={60}
            disabled={busy}
            placeholder="Laptop"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <button
          type="submit"
          className={cn(btn("primary", "small"), "mb-1")}
          disabled={busy || !name.trim()}
          aria-busy={busy}
        >
          Pair device
        </button>
      </form>
      <p role="alert" className="text-xs text-danger-fg not-empty:mt-2">
        {error}
      </p>
      {paired ? (
        <div className="mt-3 flex flex-col gap-2 text-ui">
          <p className="m-0 leading-copy text-pretty">
            On the other PC, choose Remote API, then Use a device key instead,
            and enter an address and this key. The key is shown only now.
          </p>
          {paired.network.urls.length === 0 ? (
            <p className="m-0">No network address found</p>
          ) : null}
          {paired.network.urls.map((url) => (
            <code key={url} className="break-all select-all">
              {url}
            </code>
          ))}
          <code className="break-all select-all">{paired.key}</code>
        </div>
      ) : null}
    </div>
  );
}
