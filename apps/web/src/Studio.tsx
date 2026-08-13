import { useRef, useState, type FormEvent } from 'react';
import { Button, Panel } from '@ono/ui';
import init, {
  adPublicKey,
  buildSlotBundle,
  decodeOnion,
  encodeDelegation,
  encodeManifest,
  encryptAdKeyBundle,
  decryptAdKeyBundle,
  keyBundlePublicKey,
  signRecord,
  validateFinalizedTransaction,
} from './ono-wasm/ono_wasm';

type Scope = 'hourly' | 'daily' | 'weekly' | 'monthly';
type Epochs = Record<Scope, number>;
type BundleRole = 'primary' | 'replacement' | 'cancel';
interface BundleResult {
  primary_psbt: number[];
  replacement_psbt: number[];
  cancel_psbt: number[];
  input_sats: bigint;
  burn_sats: bigint;
  primary_fee: bigint;
  replacement_fee: bigint;
  cancel_fee: bigint;
}

const scopeBytes: Record<Scope, number> = { hourly: 0, daily: 1, weekly: 2, monthly: 3 };
let wasmReady: Promise<unknown> | undefined;

export function Studio({ epochs }: { epochs?: Epochs | undefined }) {
  const secret = useRef<Uint8Array | undefined>(undefined);
  const [burn, setBurn] = useState('');
  const [scope, setScope] = useState<Scope>('hourly');
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [bundle, setBundle] = useState<BundleResult>();
  const [finalized, setFinalized] = useState<Partial<Record<BundleRole, string>>>({});
  const [backupPassword, setBackupPassword] = useState('');
  const [keyStatus, setKeyStatus] = useState('A new session key will be generated locally.');

  async function construct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      wasmReady ??= init();
      await wasmReady;
      const data = new FormData(event.currentTarget);
      const onionKey = decodeOnion(required(data, 'onion'));
      const manifest = encodeManifest({
        title: required(data, 'title'),
        summary: required(data, 'summary'),
        description: String(data.get('description') ?? ''),
        category: Number(required(data, 'category')),
        tags: splitList(String(data.get('tags') ?? '')),
        languages: splitList(required(data, 'languages')),
        icon: null,
        banner: null,
      }) as { bytes: number[]; hash: number[] };
      if (!secret.current) {
        secret.current = crypto.getRandomValues(new Uint8Array(32));
        setKeyStatus(`Session key ready · ${shortKey(adPublicKey(secret.current))}`);
      }
      const nonce = crypto.getRandomValues(new Uint8Array(16));
      const epoch = epochs?.[scope] ?? 324_000;
      const record = signRecord(
        1,
        scopeBytes[scope],
        epoch,
        BigInt(burn),
        nonce,
        new Uint8Array(onionKey),
        secret.current,
        new Uint8Array(manifest.hash),
      );
      const delegation = encodeDelegation(new Uint8Array(onionKey), epoch, epoch + 4_320, [
        adPublicKey(secret.current),
      ]);
      const changeScript = hexBytes(required(data, 'changeScript'));
      const refundScript = hexBytes(required(data, 'refundScript'));
      const result = buildSlotBundle(
        record,
        [
          {
            txid: required(data, 'txid'),
            vout: Number(required(data, 'vout')),
            value_sats: BigInt(required(data, 'inputSats')),
            script_pubkey_hex: required(data, 'inputScript'),
          },
        ],
        changeScript,
        refundScript,
        BigInt(required(data, 'primaryFee')),
        BigInt(required(data, 'replacementFee')),
        BigInt(required(data, 'cancelFee')),
      ) as BundleResult;
      setBundle(result);
      setFinalized({});
      downloadBytes('ono-manifest.cbor', new Uint8Array(manifest.bytes), 'application/cbor');
      downloadBytes('delegation.cbor', delegation, 'application/cbor');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function exportKeyBackup() {
    setBusy(true);
    setError('');
    try {
      if (backupPassword.length < 12)
        throw new Error('Use a backup password of at least 12 characters');
      wasmReady ??= init();
      await wasmReady;
      if (!secret.current) secret.current = crypto.getRandomValues(new Uint8Array(32));
      const bytes = encryptAdKeyBundle(
        secret.current,
        backupPassword,
        crypto.getRandomValues(new Uint8Array(16)),
        crypto.getRandomValues(new Uint8Array(24)),
      );
      downloadBytes('ono-ad-key.onokey', bytes, 'application/octet-stream');
      setKeyStatus(`Encrypted backup exported · ${shortKey(keyBundlePublicKey(bytes))}`);
      setBackupPassword('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function importKeyBackup(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      if (file.size === 0 || file.size > 1_024)
        throw new Error('Encrypted key file is empty or too large');
      if (!backupPassword) throw new Error('Enter the encrypted backup password first');
      wasmReady ??= init();
      await wasmReady;
      const bytes = new Uint8Array(await file.arrayBuffer());
      const restored = decryptAdKeyBundle(bytes, backupPassword);
      secret.current?.fill(0);
      secret.current = restored;
      setKeyStatus(`Encrypted key restored · ${shortKey(keyBundlePublicKey(bytes))}`);
      setBackupPassword('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function importFinalized(role: BundleRole, file: File | undefined) {
    if (!bundle || !file) return;
    setError('');
    try {
      if (file.size === 0 || file.size > 400_000)
        throw new Error('Transaction file is empty or too large');
      wasmReady ??= init();
      await wasmReady;
      const supplied = new Uint8Array(await file.arrayBuffer());
      const rawTransaction = decodeTransactionFile(supplied);
      const reviewedPsbt = new Uint8Array(
        role === 'primary'
          ? bundle.primary_psbt
          : role === 'replacement'
            ? bundle.replacement_psbt
            : bundle.cancel_psbt,
      );
      const txid = validateFinalizedTransaction(reviewedPsbt, rawTransaction);
      setFinalized((current) => ({ ...current, [role]: txid }));
      downloadBytes(`ono-${role}-${txid}.tx`, rawTransaction, 'application/octet-stream');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  return (
    <section className="studio">
      <div className="studio-intro">
        <p className="eyebrow">ADVERTISER STUDIO / SIGNET</p>
        <h1>Publish a signal.</h1>
        <p className="lede">
          Construct three externally signable PSBTs locally. ONO never receives your wallet seed or
          onion identity secret.
        </p>
      </div>
      <form className="studio-grid" onSubmit={construct}>
        <ol className="steps">
          <li className="current">
            01 <span>Advertisement</span>
          </li>
          <li className="current">
            02 <span>Funding</span>
          </li>
          <li className={bundle ? 'current' : ''}>
            03 <span>Export PSBTs</span>
          </li>
        </ol>
        <Panel className="form-panel">
          <p className="eyebrow">MANIFEST / BURN / MANUAL CONFIRMED UTXO</p>
          <div className="form-columns">
            <label>
              ONION V3 HOSTNAME
              <input name="onion" required placeholder="56 lowercase characters.onion" />
            </label>
            <label>
              ADVERTISEMENT TITLE
              <input name="title" required maxLength={80} />
            </label>
            <label>
              SUMMARY
              <input name="summary" required maxLength={200} />
            </label>
            <label>
              DESCRIPTION
              <textarea name="description" maxLength={2000} />
            </label>
            <label>
              CATEGORY
              <select name="category" defaultValue="9">
                <option value="0">Search & Directories</option>
                <option value="1">News & Publishing</option>
                <option value="2">Community</option>
                <option value="3">Communication</option>
                <option value="4">Commerce</option>
                <option value="5">Finance</option>
                <option value="6">Hosting & Files</option>
                <option value="7">Privacy & Security</option>
                <option value="8">Entertainment</option>
                <option value="9">Other</option>
              </select>
            </label>
            <label>
              LANGUAGES
              <input name="languages" required defaultValue="en" placeholder="en, ar" />
            </label>
            <label>
              TAGS
              <input name="tags" placeholder="privacy, publishing" />
            </label>
            <label>
              SCOPE
              <select value={scope} onChange={(event) => setScope(event.target.value as Scope)}>
                <option value="hourly">Hourly · 6 blocks</option>
                <option value="daily">Daily · 144 blocks</option>
                <option value="weekly">Weekly · 1,008 blocks</option>
                <option value="monthly">Monthly · 4,320 blocks</option>
              </select>
            </label>
            <label>
              EXACT BURN IN SATS
              <input
                required
                inputMode="numeric"
                value={burn}
                onChange={(event) => setBurn(event.target.value.replace(/\D/g, ''))}
                placeholder="1000 minimum"
              />
            </label>
            <label>
              CONFIRMED INPUT TXID
              <input name="txid" required pattern="[0-9a-fA-F]{64}" />
            </label>
            <label>
              INPUT VOUT
              <input name="vout" required type="number" min="0" />
            </label>
            <label>
              INPUT VALUE SATS
              <input name="inputSats" required inputMode="numeric" />
            </label>
            <label>
              INPUT SCRIPTPUBKEY HEX
              <input name="inputScript" required pattern="[0-9a-fA-F]+" />
            </label>
            <label>
              CHANGE SCRIPTPUBKEY HEX
              <input name="changeScript" required pattern="[0-9a-fA-F]+" />
            </label>
            <label>
              REFUND SCRIPTPUBKEY HEX
              <input name="refundScript" required pattern="[0-9a-fA-F]+" />
            </label>
            <label>
              PRIMARY FEE SATS
              <input name="primaryFee" required defaultValue="1000" inputMode="numeric" />
            </label>
            <label>
              REPLACEMENT FEE SATS
              <input name="replacementFee" required defaultValue="2000" inputMode="numeric" />
            </label>
            <label>
              CANCEL FEE SATS
              <input name="cancelFee" required defaultValue="3000" inputMode="numeric" />
            </label>
          </div>
          <div className="warning">
            The cancel is mitigation, not a guarantee. A miner may confirm the burn after broadcast.
            Taproot inputs may carry non-Bitcoin assets; use a dedicated payment UTXO.
          </div>
          <fieldset className="key-custody">
            <legend>AD-SIGNING KEY BACKUP</legend>
            <p>{keyStatus}</p>
            <label>
              BACKUP PASSWORD
              <input
                type="password"
                autoComplete="new-password"
                value={backupPassword}
                onChange={(event) => setBackupPassword(event.target.value)}
              />
            </label>
            <div className="key-actions">
              <Button type="button" disabled={busy} onClick={() => void exportKeyBackup()}>
                EXPORT ENCRYPTED KEY
              </Button>
              <label>
                RESTORE ENCRYPTED KEY
                <input
                  type="file"
                  accept=".onokey,application/octet-stream"
                  onChange={(event) => void importKeyBackup(event.currentTarget.files?.[0])}
                />
              </label>
            </div>
            <small>
              Argon2id 64 MiB / 3 passes · XChaCha20-Poly1305. The password and plaintext key are
              never persisted or transmitted.
            </small>
          </fieldset>
          <label className="ack">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(event) => setAcknowledged(event.target.checked)}
            />{' '}
            I authorize exactly {Number(burn || 0).toLocaleString()} sats of irreversible burn and
            reviewed all three fees and refund script.
          </label>
          {error && (
            <div className="warning" role="alert">
              {error}
            </div>
          )}
          <Button disabled={busy || !acknowledged || Number(burn) < 1000}>
            {busy ? 'CONSTRUCTING LOCALLY…' : 'BUILD THREE PSBTs →'}
          </Button>
          {bundle && (
            <div className="exports">
              <p className="eyebrow">PORTABLE PSBT V0 EXPORTS</p>
              <Button
                type="button"
                onClick={() => downloadPsbt('ono-primary.psbt', bundle.primary_psbt)}
              >
                PRIMARY · {bundle.primary_fee.toLocaleString()} SAT FEE
              </Button>
              <FinalizedImport role="primary" txid={finalized.primary} onImport={importFinalized} />
              <Button
                type="button"
                onClick={() => downloadPsbt('ono-replacement.psbt', bundle.replacement_psbt)}
              >
                RBF REPLACEMENT · {bundle.replacement_fee.toLocaleString()} SAT FEE
              </Button>
              <FinalizedImport
                role="replacement"
                txid={finalized.replacement}
                onImport={importFinalized}
              />
              <Button
                type="button"
                onClick={() => downloadPsbt('ono-cancel.psbt', bundle.cancel_psbt)}
              >
                POST-WINDOW CANCEL · {bundle.cancel_fee.toLocaleString()} SAT FEE
              </Button>
              <FinalizedImport role="cancel" txid={finalized.cancel} onImport={importFinalized} />
              <div className="warning">
                Imported transactions are accepted only when Rust verifies that every input, output,
                locktime, sequence, burn, refund, and fee matches the PSBT you reviewed. ONO does
                not broadcast automatically.
              </div>
            </div>
          )}
        </Panel>
        <aside className="cost-tray">
          <span className="label">PLANNED BURN</span>
          <strong>{Number(burn || 0).toLocaleString()}</strong>
          <small>SATS · EXACT</small>
          <hr />
          <span className="label">EPOCH</span>
          <b>#{(epochs?.[scope] ?? 324_000).toLocaleString()}</b>
          <span className="label">NETWORK</span>
          <b>SIGNET</b>
          <span className="label">KEY CUSTODY</span>
          <b>SESSION MEMORY ONLY</b>
        </aside>
      </form>
    </section>
  );
}

function FinalizedImport({
  role,
  txid,
  onImport,
}: {
  role: BundleRole;
  txid?: string | undefined;
  onImport: (role: BundleRole, file: File | undefined) => Promise<void>;
}) {
  return (
    <label>
      IMPORT FINALIZED {role.toUpperCase()} TRANSACTION
      <input
        type="file"
        accept=".tx,.hex,application/octet-stream,text/plain"
        onChange={(event) => void onImport(role, event.currentTarget.files?.[0])}
      />
      {txid && <small>VERIFIED TXID {txid}</small>}
    </label>
  );
}

function required(data: FormData, name: string): string {
  const value = String(data.get(name) ?? '').trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}
function splitList(value: string): string[] {
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}
function hexBytes(value: string): Uint8Array {
  if (value.length % 2 || !/^[0-9a-f]+$/i.test(value))
    throw new Error('Script hex must contain complete bytes');
  return Uint8Array.from(value.match(/.{2}/g) ?? [], (byte) => Number.parseInt(byte, 16));
}
function decodeTransactionFile(value: Uint8Array): Uint8Array {
  const text = new TextDecoder().decode(value).trim();
  if (/^[0-9a-fA-F]+$/.test(text) && text.length % 2 === 0) return hexBytes(text);
  return value;
}
function shortKey(value: Uint8Array): string {
  const hex = [...value].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}…${hex.slice(-8)}`;
}
function downloadPsbt(name: string, bytes: number[]) {
  downloadBytes(name, new Uint8Array(bytes), 'application/octet-stream');
}
function downloadBytes(name: string, bytes: Uint8Array, type: string) {
  const copy = Uint8Array.from(bytes);
  const url = URL.createObjectURL(new Blob([copy.buffer], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
