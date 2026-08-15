import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button, Panel } from '@ono/ui';
import { browserWalletAdapters, type WalletAdapter } from '@ono/wallets';
import init, {
  adPublicKey,
  buildSlotBundle,
  decodeOnion,
  encodeDelegation,
  encodeManifest,
  encryptAdKeyBundle,
  extractFinalizedPsbt,
  decryptAdKeyBundle,
  keyBundlePublicKey,
  selectFundingInputs,
  signContentUpload,
  signRecord,
  validateFinalizedTransaction,
} from './ono-wasm/ono_wasm';
import {
  bridgeRpc,
  clearBridgeSession,
  loadBridgeSession,
  pairBridge,
  saveBridgeSession,
  type BridgeSession,
} from './bridgeClient';
import { clearAdvertiserDraft, loadAdvertiserDraft, saveAdvertiserDraft } from './db';
import { sanitizeCreativeImage } from './SafeCreativeImage';
import { UrPsbtDialog } from './UrPsbtDialog';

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
  epoch: number;
}
interface FinalizedTransaction {
  txid: string;
  rawTransaction: Uint8Array;
}
interface ScheduleResult {
  id: number;
  txid: string;
  existing?: boolean;
}
interface BridgeSchedule {
  id: number;
  role: BundleRole;
  txid: string;
  trigger_height: number;
  state: string;
  last_error?: string;
}
interface BridgeEvent {
  id: number;
  created_at: number;
  kind: string;
  schedule_id?: number;
  role?: BundleRole;
  state: string;
  message: string;
}
interface FundingValue {
  txid: string;
  vout: number;
  value_sats: bigint;
  script_pubkey_hex: string;
}
interface BridgeUtxo extends FundingValue {
  confirmations: number;
}
interface CreativeArtifact {
  bytes: Uint8Array;
  hash: Uint8Array;
}

const scopeBytes: Record<Scope, number> = { hourly: 0, daily: 1, weekly: 2, monthly: 3 };
let wasmReady: Promise<unknown> | undefined;

export function Studio({
  epochs,
  contentStores,
}: {
  epochs?: Epochs | undefined;
  contentStores: Array<{ id: string; url: string }>;
}) {
  const form = useRef<HTMLFormElement | null>(null);
  const draftTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const secret = useRef<Uint8Array | undefined>(undefined);
  const [burn, setBurn] = useState('');
  const [scope, setScope] = useState<Scope>('hourly');
  const [reviewRevision, setReviewRevision] = useState(0);
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [bundle, setBundle] = useState<BundleResult>();
  const [finalized, setFinalized] = useState<Partial<Record<BundleRole, FinalizedTransaction>>>({});
  const [backupPassword, setBackupPassword] = useState('');
  const [keyStatus, setKeyStatus] = useState('A new session key will be generated locally.');
  const [draftStatus, setDraftStatus] = useState('Loading local draft…');
  const [bridgeUrl, setBridgeUrl] = useState('');
  const [pairingCode, setPairingCode] = useState('');
  const [bridgeSession, setBridgeSession] = useState<BridgeSession>();
  const [bridgeStatus, setBridgeStatus] = useState('Bridge not paired.');
  const [scheduled, setScheduled] = useState<Partial<Record<BundleRole, ScheduleResult>>>({});
  const [bridgeSchedules, setBridgeSchedules] = useState<BridgeSchedule[]>([]);
  const [bridgeEvents, setBridgeEvents] = useState<BridgeEvent[]>([]);
  const [wallets, setWallets] = useState<WalletAdapter[]>([]);
  const [walletId, setWalletId] = useState('');
  const [selectedFunding, setSelectedFunding] = useState<FundingValue[]>([]);
  const [creative, setCreative] = useState<CreativeArtifact>();
  const [contentStoreId, setContentStoreId] = useState(contentStores[0]?.id ?? '');
  const [uploadRole, setUploadRole] = useState<'primary' | 'replacement'>('primary');
  const [uploadStatus, setUploadStatus] = useState(
    'Not uploaded. A confirmed ad transaction is required.',
  );
  const [urDialog, setUrDialog] = useState<
    { role: BundleRole; mode: 'export' | 'import' } | undefined
  >();
  const [activeStep, setActiveStep] = useState<1 | 2 | 3>(1);
  const [feeTier, setFeeTier] = useState<'standard' | 'elevated' | 'express' | 'custom'>('standard');
  const [iconName, setIconName] = useState('');
  const [bannerName, setBannerName] = useState('');

  function applyFeeTier(tier: 'standard' | 'elevated' | 'express' | 'custom') {
    setFeeTier(tier);
    if (!form.current) return;
    const primary = form.current.elements.namedItem('primaryFee');
    const replacement = form.current.elements.namedItem('replacementFee');
    const cancel = form.current.elements.namedItem('cancelFee');
    if (
      primary instanceof HTMLInputElement &&
      replacement instanceof HTMLInputElement &&
      cancel instanceof HTMLInputElement
    ) {
      if (tier === 'standard') {
        primary.value = '1000';
        replacement.value = '2000';
        cancel.value = '3000';
      } else if (tier === 'elevated') {
        primary.value = '2500';
        replacement.value = '5000';
        cancel.value = '7500';
      } else if (tier === 'express') {
        primary.value = '5000';
        replacement.value = '10000';
        cancel.value = '15000';
      }
    }
    setReviewRevision((c) => c + 1);
  }

  function updateBurn(val: string | number) {
    const numStr = String(val).replace(/\D/g, '');
    setBurn(numStr);
    if (form.current) {
      const input = form.current.elements.namedItem('burn');
      if (input instanceof HTMLInputElement) input.value = numStr;
    }
    setReviewRevision((c) => c + 1);
  }

  useEffect(() => {
    const session = loadBridgeSession();
    if (session) {
      setBridgeSession(session);
      setBridgeUrl(session.baseUrl);
      setBridgeStatus('Paired for this browser tab.');
    }
    void loadAdvertiserDraft()
      .then((draft) => {
        if (!draft || !form.current) {
          setDraftStatus('Public draft autosave is ready.');
          return;
        }
        for (const [name, value] of Object.entries(draft.fields)) {
          const control = form.current.elements.namedItem(name);
          if (
            control instanceof HTMLInputElement ||
            control instanceof HTMLTextAreaElement ||
            control instanceof HTMLSelectElement
          )
            control.value = value;
        }
        if (isScope(draft.fields.scope)) setScope(draft.fields.scope);
        setBurn(draft.fields.burn ?? '');
        setDraftStatus(`Restored local draft saved ${new Date(draft.savedAt).toLocaleString()}.`);
      })
      .catch(() => setDraftStatus('Draft storage is unavailable in this browser.'));
    return () => clearTimeout(draftTimer.current);
  }, []);

  useEffect(() => {
    if (!bridgeSession) return;
    let active = true;
    const refresh = async () => {
      try {
        const [schedules, events] = await Promise.all([
          bridgeRpc<BridgeSchedule[]>(bridgeSession, 'bundle.list'),
          bridgeRpc<BridgeEvent[]>(bridgeSession, 'events.tail', { after_id: 0, limit: 100 }),
        ]);
        if (active) {
          setBridgeSchedules(schedules);
          setBridgeEvents(events);
        }
      } catch (cause) {
        if (active)
          setBridgeStatus(
            `Bridge activity unavailable: ${cause instanceof Error ? cause.message : String(cause)}`,
          );
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [bridgeSession]);

  async function detectWallets() {
    const detected: WalletAdapter[] = [];
    for (const adapter of browserWalletAdapters(window))
      if (await adapter.detect()) detected.push(adapter);
    setWallets(detected);
    setWalletId((current) =>
      detected.some((item) => item.id === current) ? current : (detected[0]?.id ?? ''),
    );
  }

  useEffect(() => {
    void detectWallets();
  }, []);

  useEffect(() => {
    setContentStoreId((current) =>
      contentStores.some((store) => store.id === current) ? current : (contentStores[0]?.id ?? ''),
    );
  }, [contentStores]);

  const selectedEpoch = epochs?.[scope];
  const review = transactionReview(
    form.current,
    selectedFunding,
    burn,
    selectedEpoch,
    reviewRevision,
  );
  useEffect(() => {
    if (!bundle || selectedEpoch === bundle.epoch) return;
    invalidateDerivedBundle();
    setError('The verified epoch changed. Review the new eligible heights and rebuild the bundle.');
  }, [selectedEpoch]);

  function queueDraftSave(currentForm: HTMLFormElement) {
    clearTimeout(draftTimer.current);
    const data = new FormData(currentForm);
    const fields = Object.fromEntries(
      draftFieldNames.map((name) => [name, String(data.get(name) ?? '')]),
    );
    draftTimer.current = setTimeout(() => {
      void saveAdvertiserDraft(fields).then(() => setDraftStatus('Public draft saved locally.'));
    }, 350);
  }

  function invalidateDerivedBundle() {
    setBundle(undefined);
    setCreative(undefined);
    setFinalized({});
    setScheduled({});
    setUploadStatus('Not uploaded. A confirmed ad transaction is required.');
    setAcknowledged(false);
  }

  async function construct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (selectedEpoch === undefined)
        throw new Error('Wait for verified chain quorum before constructing a burn bundle');
      wasmReady ??= init();
      await wasmReady;
      const data = new FormData(event.currentTarget);
      const onionKey = decodeOnion(required(data, 'onion'));
      const icon = await sanitizedUpload(data, 'icon', 32 * 1_024);
      const banner = await sanitizedUpload(data, 'banner', 192 * 1_024);
      const manifest = encodeManifest({
        title: required(data, 'title').normalize('NFC'),
        summary: required(data, 'summary').normalize('NFC'),
        description: String(data.get('description') ?? '').normalize('NFC'),
        category: Number(required(data, 'category')),
        tags: splitList(String(data.get('tags') ?? '')),
        languages: splitList(required(data, 'languages')),
        icon,
        banner,
      }) as { bytes: number[]; hash: number[] };
      if (!secret.current) {
        secret.current = crypto.getRandomValues(new Uint8Array(32));
        setKeyStatus(`Session key ready · ${shortKey(adPublicKey(secret.current))}`);
      }
      const nonce = crypto.getRandomValues(new Uint8Array(16));
      const epoch = selectedEpoch;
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
      const funding: FundingValue[] =
        selectedFunding.length > 0
          ? selectedFunding
          : [
              {
                txid: required(data, 'txid'),
                vout: Number(required(data, 'vout')),
                value_sats: BigInt(required(data, 'inputSats')),
                script_pubkey_hex: required(data, 'inputScript'),
              },
            ];
      const result = buildSlotBundle(
        record,
        funding,
        changeScript,
        refundScript,
        BigInt(required(data, 'primaryFee')),
        BigInt(required(data, 'replacementFee')),
        BigInt(required(data, 'cancelFee')),
      ) as BundleResult;
      setBundle({ ...result, epoch });
      setCreative({
        bytes: new Uint8Array(manifest.bytes),
        hash: new Uint8Array(manifest.hash),
      });
      setFinalized({});
      setScheduled({});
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
      invalidateDerivedBundle();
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
      await acceptFinalizedBytes(role, decodeTransactionFile(supplied));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  async function acceptFinalizedBytes(role: BundleRole, supplied: Uint8Array) {
    if (!bundle) throw new Error('Build and review the PSBT bundle first');
    wasmReady ??= init();
    await wasmReady;
    const reviewedPsbt = new Uint8Array(
      role === 'primary'
        ? bundle.primary_psbt
        : role === 'replacement'
          ? bundle.replacement_psbt
          : bundle.cancel_psbt,
    );
    const isPsbt =
      supplied.length >= 5 &&
      supplied.slice(0, 5).every((byte, index) => byte === [0x70, 0x73, 0x62, 0x74, 0xff][index]);
    const rawTransaction = isPsbt ? extractFinalizedPsbt(reviewedPsbt, supplied) : supplied;
    const txid = validateFinalizedTransaction(reviewedPsbt, rawTransaction);
    setFinalized((current) => ({ ...current, [role]: { txid, rawTransaction } }));
    downloadBytes(`ono-${role}-${txid}.tx`, rawTransaction, 'application/octet-stream');
  }

  async function signWithWallet(role: BundleRole) {
    if (!bundle || !form.current) return;
    const adapter = wallets.find((item) => item.id === walletId);
    if (!adapter) {
      setError('Select an installed wallet first');
      return;
    }
    setBusy(true);
    setError('');
    try {
      wasmReady ??= init();
      await wasmReady;
      const signingAddress = String(new FormData(form.current).get('signingAddress') ?? '').trim();
      if (!signingAddress)
        throw new Error('Funding signing address is required for wallet routing');
      const reviewed = new Uint8Array(
        role === 'primary'
          ? bundle.primary_psbt
          : role === 'replacement'
            ? bundle.replacement_psbt
            : bundle.cancel_psbt,
      );
      const signedPsbt = await adapter.sign({
        role,
        psbtV0: reviewed,
        signingAddress,
        inputIndexes: Array.from(
          { length: selectedFunding.length > 0 ? selectedFunding.length : 1 },
          (_, index) => index,
        ),
        network: 'signet',
      });
      const rawTransaction = extractFinalizedPsbt(reviewed, signedPsbt);
      const txid = validateFinalizedTransaction(reviewed, rawTransaction);
      setFinalized((current) => ({ ...current, [role]: { txid, rawTransaction } }));
      downloadBytes(`ono-${role}-${txid}.tx`, rawTransaction, 'application/octet-stream');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function pairLocalBridge() {
    setBusy(true);
    setError('');
    try {
      const session = await pairBridge(bridgeUrl, pairingCode);
      saveBridgeSession(session);
      setBridgeSession(session);
      setBridgeUrl(session.baseUrl);
      setPairingCode('');
      setBridgeStatus('Paired for this browser tab. Capability remains in session storage.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function discoverPrivateUtxos() {
    if (!bridgeSession || !form.current) {
      setError('Pair the local bridge first');
      return;
    }
    setBusy(true);
    setError('');
    try {
      wasmReady ??= init();
      await wasmReady;
      const data = new FormData(form.current);
      const address = required(data, 'signingAddress');
      const burnSats = BigInt(burn);
      const replacementFee = BigInt(required(data, 'replacementFee'));
      const cancelFee = BigInt(required(data, 'cancelFee'));
      const adTarget = burnSats + replacementFee + 546n;
      const cancelTarget = cancelFee + 546n;
      const requiredSats = adTarget > cancelTarget ? adTarget : cancelTarget;
      const response = await bridgeRpc<{
        height: number;
        utxos: Array<Omit<BridgeUtxo, 'value_sats'> & { value_sats: number }>;
      }>(bridgeSession, 'bitcoin.utxos', { address });
      const candidates = response.utxos.map((utxo) => ({
        ...utxo,
        value_sats: BigInt(utxo.value_sats),
      }));
      const selected = selectFundingInputs(candidates, requiredSats) as FundingValue[];
      invalidateDerivedBundle();
      setSelectedFunding(selected);
      setBridgeStatus(
        `Selected ${selected.length} confirmed Core UTXO${selected.length === 1 ? '' : 's'} at height ${response.height}.`,
      );
    } catch (cause) {
      setSelectedFunding([]);
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function scheduleBundle() {
    if (
      !bridgeSession ||
      !bundle ||
      !finalized.primary ||
      !finalized.replacement ||
      !finalized.cancel
    )
      return;
    setBusy(true);
    setError('');
    try {
      const roles: BundleRole[] = ['primary', 'replacement', 'cancel'];
      const results: Partial<Record<BundleRole, ScheduleResult>> = {};
      for (const [offset, role] of roles.entries()) {
        const transaction = finalized[role]!;
        const reviewedPsbt =
          role === 'primary'
            ? bundle.primary_psbt
            : role === 'replacement'
              ? bundle.replacement_psbt
              : bundle.cancel_psbt;
        results[role] = await bridgeRpc<ScheduleResult>(bridgeSession, 'bundle.schedule', {
          role,
          reviewed_psbt_hex: bytesHex(new Uint8Array(reviewedPsbt)),
          raw_tx_hex: bytesHex(transaction.rawTransaction),
          trigger_height: bundle.epoch + offset,
        });
      }
      setScheduled(results);
      setBridgeStatus(
        'All three verified transactions are scheduled. The bridge monitors shared inputs.',
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function cancelSchedule(id: number) {
    if (!bridgeSession) return;
    setBusy(true);
    try {
      const result = await bridgeRpc<{ cancelled: boolean }>(bridgeSession, 'bundle.cancel', {
        id,
      });
      setBridgeStatus(
        result.cancelled
          ? `Schedule #${id} cancelled.`
          : `Schedule #${id} was no longer cancellable.`,
      );
      setBridgeSchedules(await bridgeRpc<BridgeSchedule[]>(bridgeSession, 'bundle.list'));
      setBridgeEvents(
        await bridgeRpc<BridgeEvent[]>(bridgeSession, 'events.tail', {
          after_id: 0,
          limit: 100,
        }),
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function recoverSchedule(id: number) {
    if (!bridgeSession) return;
    setBusy(true);
    setError('');
    try {
      const result = await bridgeRpc<{ id: number; state: string }>(
        bridgeSession,
        'bundle.recover',
        { id },
      );
      setBridgeStatus(
        `Schedule #${result.id} reviewed against Core and moved to ${result.state.toUpperCase()}.`,
      );
      const [schedules, events] = await Promise.all([
        bridgeRpc<BridgeSchedule[]>(bridgeSession, 'bundle.list'),
        bridgeRpc<BridgeEvent[]>(bridgeSession, 'events.tail', { after_id: 0, limit: 100 }),
      ]);
      setBridgeSchedules(schedules);
      setBridgeEvents(events);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function uploadCreative() {
    const transaction = finalized[uploadRole];
    const store = contentStores.find((item) => item.id === contentStoreId);
    if (!creative || !secret.current || !transaction || !store) {
      setError('Choose a store and a finalized primary or replacement transaction');
      return;
    }
    setBusy(true);
    setError('');
    try {
      wasmReady ??= init();
      await wasmReady;
      const base = new URL(store.url, window.location.origin);
      if (base.protocol !== 'https:' && base.origin !== window.location.origin)
        throw new Error('Content store requires HTTPS or same origin');
      const hash = bytesHex(creative.hash);
      const endpoint = `${base.href.replace(/\/$/, '')}/${hash}`;
      const signature = signContentUpload(secret.current, creative.hash, transaction.txid);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30_000);
      let response: Response;
      try {
        response = await fetch(endpoint, {
          method: 'PUT',
          credentials: base.origin === window.location.origin ? 'same-origin' : 'omit',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
          cache: 'no-store',
          signal: controller.signal,
          headers: {
            'content-type': 'application/cbor',
            'x-ono-txid': transaction.txid,
            'x-ono-upload-signature': bytesHex(signature),
          },
          body: Uint8Array.from(creative.bytes).buffer,
        });
      } finally {
        clearTimeout(timeout);
      }
      if (!response.ok)
        throw new Error(
          (await response.text()).slice(0, 512) || `Content store returned HTTP ${response.status}`,
        );
      setUploadStatus(`Hash-addressed creative accepted by ${store.id}.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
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
      <form
        ref={form}
        className="studio-grid"
        onSubmit={construct}
        onInput={(event) => {
          setReviewRevision((current) => current + 1);
          if (
            event.target instanceof HTMLInputElement &&
            ['burn', 'replacementFee', 'cancelFee', 'signingAddress'].includes(event.target.name)
          )
            setSelectedFunding([]);
          if (
            (event.target instanceof HTMLInputElement ||
              event.target instanceof HTMLTextAreaElement ||
              event.target instanceof HTMLSelectElement) &&
            draftFieldNames.includes(event.target.name) &&
            bundle
          )
            invalidateDerivedBundle();
          if (
            (event.target instanceof HTMLInputElement ||
              event.target instanceof HTMLSelectElement) &&
            reviewedFieldNames.includes(event.target.name)
          )
            setAcknowledged(false);
          queueDraftSave(event.currentTarget);
        }}
      >
        <ol className="steps">
          <li
            className={activeStep === 1 ? 'current' : 'completed'}
            onClick={() => setActiveStep(1)}
            role="button"
            tabIndex={0}
          >
            01 <span>Creative &amp; Identity</span>
          </li>
          <li
            className={activeStep === 2 ? 'current' : activeStep > 2 ? 'completed' : ''}
            onClick={() => setActiveStep(2)}
            role="button"
            tabIndex={0}
          >
            02 <span>Burn &amp; Fee Strategy</span>
          </li>
          <li
            className={activeStep === 3 ? 'current' : bundle ? 'completed' : ''}
            onClick={() => setActiveStep(3)}
            role="button"
            tabIndex={0}
          >
            03 <span>Funding &amp; Signing</span>
          </li>
        </ol>

        <Panel className="form-panel">
          {/* STEP 1: CREATIVE & IDENTITY */}
          <div className="step-section" style={{ display: activeStep === 1 ? 'flex' : 'none' }}>
            <p className="eyebrow">STEP 01 // MANIFEST &amp; IDENTITY</p>
            <div className="form-columns">
              <label>
                ONION V3 HOSTNAME
                <input name="onion" required placeholder="56 lowercase characters.onion" spellCheck={false} />
              </label>
              <label>
                ADVERTISEMENT TITLE
                <input name="title" required maxLength={80} placeholder="e.g. Sovereign Vault Explorer" />
              </label>
              <label>
                SUMMARY (LEDE)
                <input name="summary" required maxLength={200} placeholder="Short punchy summary of your service" />
              </label>
              <label>
                CATEGORY
                <select name="category" defaultValue="9">
                  <option value="0">Search &amp; Directories</option>
                  <option value="1">News &amp; Publishing</option>
                  <option value="2">Community</option>
                  <option value="3">Communication</option>
                  <option value="4">Commerce</option>
                  <option value="5">Finance</option>
                  <option value="6">Hosting &amp; Files</option>
                  <option value="7">Privacy &amp; Security</option>
                  <option value="8">Entertainment</option>
                  <option value="9">Other</option>
                </select>
              </label>
              <label>
                LANGUAGES
                <input name="languages" required defaultValue="en" placeholder="en, ar, es" />
              </label>
              <label>
                TAGS
                <input name="tags" placeholder="privacy, publishing, payments" />
              </label>
            </div>

            <label>
              FULL SERVICE DESCRIPTION
              <textarea name="description" maxLength={2000} placeholder="Detailed description of features, security model, and usage." />
            </label>

            <div className="media-uploads-grid">
              <label className="media-dropzone">
                <span className="label">SERVICE ICON (32 KIB MAX · PNG/WEBP)</span>
                <span style={{ fontSize: 12, color: 'var(--cyan)' }}>
                  {iconName ? `✓ ${iconName}` : '📁 Click to choose icon image'}
                </span>
                <input
                  name="icon"
                  type="file"
                  accept="image/png,image/webp"
                  onChange={(e) => setIconName(e.target.files?.[0]?.name ?? '')}
                />
              </label>
              <label className="media-dropzone">
                <span className="label">SERVICE BANNER (192 KIB MAX · PNG/WEBP)</span>
                <span style={{ fontSize: 12, color: 'var(--cyan)' }}>
                  {bannerName ? `✓ ${bannerName}` : '📁 Click to choose banner image'}
                </span>
                <input
                  name="banner"
                  type="file"
                  accept="image/png,image/webp"
                  onChange={(e) => setBannerName(e.target.files?.[0]?.name ?? '')}
                />
              </label>
            </div>

            <div className="step-actions">
              <span className="label" style={{ color: 'var(--muted)' }}>STEP 1 OF 3</span>
              <Button type="button" onClick={() => setActiveStep(2)}>
                CONTINUE TO BURN &amp; SCOPE →
              </Button>
            </div>
          </div>

          {/* STEP 2: BURN & FEE STRATEGY */}
          <div className="step-section" style={{ display: activeStep === 2 ? 'flex' : 'none' }}>
            <p className="eyebrow">STEP 02 // TIME SCOPE &amp; SIGNAL BURN</p>

            <div>
              <span className="label">TIME SCOPE (LEADERBOARD DURATION)</span>
              <div className="scope-cards-grid">
                {(['hourly', 'daily', 'weekly', 'monthly'] as Scope[]).map((s) => (
                  <div
                    key={s}
                    className={`scope-card ${scope === s ? 'selected' : ''}`}
                    onClick={() => {
                      setScope(s);
                      if (form.current) {
                        const sel = form.current.elements.namedItem('scope');
                        if (sel instanceof HTMLSelectElement) sel.value = s;
                      }
                      setReviewRevision((c) => c + 1);
                    }}
                  >
                    <strong>{s.toUpperCase()}</strong>
                    <small>
                      {s === 'hourly'
                        ? '6 blocks (~1h)'
                        : s === 'daily'
                          ? '144 blocks (~24h)'
                          : s === 'weekly'
                            ? '1,008 blocks (~7d)'
                            : '4,320 blocks (~30d)'}
                    </small>
                  </div>
                ))}
              </div>
              <select
                name="scope"
                value={scope}
                onChange={(e) => setScope(e.target.value as Scope)}
                style={{ display: 'none' }}
              >
                <option value="hourly">Hourly · 6 blocks</option>
                <option value="daily">Daily · 144 blocks</option>
                <option value="weekly">Weekly · 1,008 blocks</option>
                <option value="monthly">Monthly · 4,320 blocks</option>
              </select>
            </div>

            {/* Interactive Burn Slider */}
            <div className="slider-control-group">
              <div className="slider-header">
                <div>
                  <span className="label">BURN AMOUNT (SIGNAL STRENGTH)</span>
                  <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--muted)' }}>
                    Higher burns achieve higher visibility on the observatory leaderboard.
                  </p>
                </div>
                <div className="slider-val-large">
                  {Number(burn || 0).toLocaleString()} <small style={{ fontSize: 14, color: 'var(--muted)' }}>SATS</small>
                </div>
              </div>

              <input
                type="range"
                className="burn-range-slider"
                min="1000"
                max="5000000"
                step="1000"
                value={Math.min(5000000, Math.max(1000, Number(burn) || 1000))}
                onChange={(e) => updateBurn(e.target.value)}
              />

              <div className="burn-chips">
                {[10_000, 50_000, 100_000, 250_000, 500_000, 1_000_000, 2_500_000, 5_000_000].map((val) => (
                  <button
                    key={val}
                    type="button"
                    className={`burn-chip ${Number(burn) === val ? 'active' : ''}`}
                    onClick={() => updateBurn(val)}
                  >
                    {val >= 1_000_000 ? `${val / 1_000_000}M` : `${val / 1_000}K`} SATS
                  </button>
                ))}
              </div>

              <label style={{ marginTop: 16 }}>
                EXACT SATOSHI AMOUNT (MANUAL)
                <input
                  required
                  name="burn"
                  inputMode="numeric"
                  value={burn}
                  onChange={(e) => updateBurn(e.target.value)}
                  placeholder="1000 minimum"
                />
              </label>
            </div>

            {/* Fee Strategy Presets */}
            <div>
              <span className="label">MINER FEE STRATEGY (SLOT CONFIRMATION SPEED)</span>
              <div className="fee-presets-grid">
                <div
                  className={`fee-preset-card ${feeTier === 'standard' ? 'selected' : ''}`}
                  onClick={() => applyFeeTier('standard')}
                >
                  <strong style={{ color: 'var(--cyan)' }}>STANDARD</strong>
                  <small>1,000 / 2,000 / 3,000 sats</small>
                  <small style={{ color: 'var(--muted-dark)' }}>Economy block target</small>
                </div>
                <div
                  className={`fee-preset-card ${feeTier === 'elevated' ? 'selected' : ''}`}
                  onClick={() => applyFeeTier('elevated')}
                >
                  <strong style={{ color: 'var(--violet)' }}>ELEVATED</strong>
                  <small>2,500 / 5,000 / 7,500 sats</small>
                  <small style={{ color: 'var(--muted-dark)' }}>Next block priority</small>
                </div>
                <div
                  className={`fee-preset-card ${feeTier === 'express' ? 'selected' : ''}`}
                  onClick={() => applyFeeTier('express')}
                >
                  <strong style={{ color: 'var(--ember)' }}>EXPRESS</strong>
                  <small>5,000 / 10,000 / 15,000 sats</small>
                  <small style={{ color: 'var(--muted-dark)' }}>High congestion priority</small>
                </div>
              </div>

              <details className="advanced-drawer">
                <summary>⚙ CUSTOM MINER FEES (ADVANCED SATS PER TRANSACTION)</summary>
                <div className="form-columns" style={{ marginTop: 14 }}>
                  <label>
                    PRIMARY FEE SATS
                    <input
                      name="primaryFee"
                      required
                      defaultValue="1000"
                      inputMode="numeric"
                      onChange={() => setFeeTier('custom')}
                    />
                  </label>
                  <label>
                    REPLACEMENT FEE SATS
                    <input
                      name="replacementFee"
                      required
                      defaultValue="2000"
                      inputMode="numeric"
                      onChange={() => setFeeTier('custom')}
                    />
                  </label>
                  <label>
                    CANCEL FEE SATS
                    <input
                      name="cancelFee"
                      required
                      defaultValue="3000"
                      inputMode="numeric"
                      onChange={() => setFeeTier('custom')}
                    />
                  </label>
                </div>
              </details>
            </div>

            <div className="step-actions">
              <Button type="button" onClick={() => setActiveStep(1)}>
                ← BACK TO CREATIVE
              </Button>
              <Button type="button" onClick={() => setActiveStep(3)}>
                CONTINUE TO FUNDING →
              </Button>
            </div>
          </div>

          {/* STEP 3: FUNDING & SIGNING */}
          <div className="step-section" style={{ display: activeStep === 3 ? 'flex' : 'none' }}>
            <p className="eyebrow">STEP 03 // UTXO FUNDING &amp; SIGNING</p>

            <fieldset className="bridge-pairing">
              <legend>PRIVATE FUNDING / LOCAL CORE BRIDGE</legend>
              <p>{bridgeStatus}</p>
              {!bridgeSession && (
                <>
                  <label>
                    LOOPBACK BRIDGE URL
                    <input
                      value={bridgeUrl}
                      onChange={(event) => setBridgeUrl(event.target.value)}
                      placeholder="http://127.0.0.1:49152"
                    />
                  </label>
                  <label>
                    ONE-TIME PAIRING CODE
                    <input
                      value={pairingCode}
                      onChange={(event) => setPairingCode(event.target.value.toLowerCase())}
                      autoComplete="off"
                    />
                  </label>
                  <Button type="button" disabled={busy} onClick={() => void pairLocalBridge()}>
                    PAIR LOCAL BRIDGE
                  </Button>
                </>
              )}
              {bridgeSession && (
                <div className="key-actions">
                  <Button
                    type="button"
                    disabled={busy || Number(burn) < 1000}
                    onClick={() => void discoverPrivateUtxos()}
                  >
                    SELECT CONFIRMED CORE UTXOs
                  </Button>
                  <Button
                    type="button"
                    onClick={() => {
                      clearBridgeSession();
                      setBridgeSession(undefined);
                      setSelectedFunding([]);
                      setBridgeStatus('Bridge session removed from this tab.');
                    }}
                  >
                    FORGET BRIDGE
                  </Button>
                </div>
              )}
              {selectedFunding.map((input) => (
                <small key={`${input.txid}:${input.vout}`}>
                  {input.txid}:{input.vout} · {input.value_sats.toLocaleString()} SATS
                </small>
              ))}
              <small>
                The address is sent only to your paired loopback bridge and Bitcoin Core. Selection
                prefers one sufficient coin, then the fewest inputs.
              </small>
            </fieldset>

            <label>
              FUNDING SIGNING ADDRESS
              <input
                name="signingAddress"
                placeholder="Required for bridge or browser-wallet signing (e.g. tb1q...)"
              />
            </label>

            {/* Manual UTXO inputs (collapsed if bridge UTXO is selected) */}
            <details className="advanced-drawer" open={selectedFunding.length === 0}>
              <summary>
                {selectedFunding.length > 0
                  ? '✓ AUTO-FUNDED FROM PAIRED CORE (CLICK FOR MANUAL UTXO OVERRIDE)'
                  : '⚙ MANUAL CONFIRMED UTXO & SCRIPT DETAILS'}
              </summary>
              <div className="form-columns" style={{ marginTop: 14 }}>
                <label>
                  CONFIRMED INPUT TXID
                  <input
                    name="txid"
                    required={selectedFunding.length === 0}
                    disabled={selectedFunding.length > 0}
                    pattern="[0-9a-fA-F]{64}"
                    placeholder="64 hex characters"
                  />
                </label>
                <label>
                  INPUT VOUT
                  <input
                    name="vout"
                    required={selectedFunding.length === 0}
                    disabled={selectedFunding.length > 0}
                    type="number"
                    min="0"
                    defaultValue="0"
                  />
                </label>
                <label>
                  INPUT VALUE SATS
                  <input
                    name="inputSats"
                    required={selectedFunding.length === 0}
                    disabled={selectedFunding.length > 0}
                    inputMode="numeric"
                    placeholder="Total satoshis in this UTXO"
                  />
                </label>
                <label>
                  INPUT SCRIPTPUBKEY HEX
                  <input
                    name="inputScript"
                    required={selectedFunding.length === 0}
                    disabled={selectedFunding.length > 0}
                    pattern="[0-9a-fA-F]+"
                    placeholder="Hex string"
                  />
                </label>
                <label>
                  CHANGE SCRIPTPUBKEY HEX
                  <input name="changeScript" required pattern="[0-9a-fA-F]+" placeholder="Change output scriptPubkey hex" />
                </label>
                <label>
                  REFUND SCRIPTPUBKEY HEX
                  <input name="refundScript" required pattern="[0-9a-fA-F]+" placeholder="Cancel refund scriptPubkey hex" />
                </label>
              </div>
            </details>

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
                  placeholder="At least 12 characters"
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

            <div className="warning">
              The cancel is mitigation, not a guarantee. A miner may confirm the burn after broadcast.
              Taproot inputs may carry non-Bitcoin assets; use a dedicated payment UTXO.
            </div>
            {selectedEpoch === undefined && (
              <div className="warning" role="status">
                Burn construction is locked until Bitcoin source quorum supplies verified eligible
                heights. You can prepare and autosave the public draft meanwhile.
              </div>
            )}

            <label className="ack">
              <input
                type="checkbox"
                checked={acknowledged}
                disabled={!review.complete}
                onChange={(event) => setAcknowledged(event.target.checked)}
              />{' '}
              I authorize exactly {review.burn.toLocaleString()} sats of irreversible burn plus at
              most {review.maximumFee.toLocaleString()} sats in miner fees (
              {review.maximumLoss.toLocaleString()} sats maximum loss). I selected the {scope} scope
              and eligible confirmation heights {review.slots ?? 'pending verified quorum'}. The
              cancel returns {review.cancelRefund?.toLocaleString() ?? 'an unverified amount'} sats to
              script {review.refundScript || 'not entered'}. Placement, safety, content availability,
              and ownership verification are not guaranteed.
            </label>

            {error && (
              <div className="warning" role="alert">
                {error}
              </div>
            )}

            <Button disabled={busy || !acknowledged || !review.complete} style={{ marginTop: 12 }}>
              {busy ? 'CONSTRUCTING LOCALLY…' : 'BUILD THREE PSBTs →'}
            </Button>

            <div className="step-actions">
              <Button type="button" onClick={() => setActiveStep(2)}>
                ← BACK TO BURN STRATEGY
              </Button>
            </div>
          </div>

          <div className="draft-status">
            <small>{draftStatus} Passwords and signing keys are never included.</small>
            <Button
              type="button"
              onClick={() =>
                void clearAdvertiserDraft().then(() =>
                  setDraftStatus('Local public draft cleared.'),
                )
              }
            >
              CLEAR LOCAL DRAFT
            </Button>
          </div>
          {bundle && (
            <div className="exports">
              <p className="eyebrow">PORTABLE PSBT V0 EXPORTS</p>
              <fieldset className="wallet-signing">
                <legend>OPTIONAL BROWSER WALLET SIGNING</legend>
                <p>
                  Wallet broadcast is always disabled. Returned PSBTs are finalized and matched
                  against the reviewed transaction locally.
                </p>
                <div className="key-actions">
                  <label>
                    INSTALLED WALLET
                    <select value={walletId} onChange={(event) => setWalletId(event.target.value)}>
                      <option value="">NONE DETECTED</option>
                      {wallets.map((wallet) => (
                        <option value={wallet.id} key={wallet.id}>
                          {wallet.id.toUpperCase()}
                        </option>
                      ))}
                    </select>
                  </label>
                  <Button type="button" onClick={() => void detectWallets()}>
                    REFRESH WALLETS
                  </Button>
                </div>
                <div className="wallet-role-actions">
                  {(['primary', 'replacement', 'cancel'] as BundleRole[]).map((role) => (
                    <Button
                      type="button"
                      disabled={busy || !walletId}
                      onClick={() => void signWithWallet(role)}
                      key={role}
                    >
                      SIGN {role.toUpperCase()} · NO BROADCAST
                    </Button>
                  ))}
                </div>
              </fieldset>
              <Button
                type="button"
                onClick={() => downloadPsbt('ono-primary.psbt', bundle.primary_psbt)}
              >
                PRIMARY · {bundle.primary_fee.toLocaleString()} SAT FEE
              </Button>
              <Button
                type="button"
                onClick={() => setUrDialog({ role: 'primary', mode: 'export' })}
              >
                PRIMARY · ANIMATED UR QR
              </Button>
              <FinalizedImport
                role="primary"
                txid={finalized.primary?.txid}
                onImport={importFinalized}
                onUrImport={() => setUrDialog({ role: 'primary', mode: 'import' })}
              />
              <Button
                type="button"
                onClick={() => downloadPsbt('ono-replacement.psbt', bundle.replacement_psbt)}
              >
                RBF REPLACEMENT · {bundle.replacement_fee.toLocaleString()} SAT FEE
              </Button>
              <Button
                type="button"
                onClick={() => setUrDialog({ role: 'replacement', mode: 'export' })}
              >
                RBF REPLACEMENT · ANIMATED UR QR
              </Button>
              <FinalizedImport
                role="replacement"
                txid={finalized.replacement?.txid}
                onImport={importFinalized}
                onUrImport={() => setUrDialog({ role: 'replacement', mode: 'import' })}
              />
              <Button
                type="button"
                onClick={() => downloadPsbt('ono-cancel.psbt', bundle.cancel_psbt)}
              >
                POST-WINDOW CANCEL · {bundle.cancel_fee.toLocaleString()} SAT FEE
              </Button>
              <Button type="button" onClick={() => setUrDialog({ role: 'cancel', mode: 'export' })}>
                POST-WINDOW CANCEL · ANIMATED UR QR
              </Button>
              <FinalizedImport
                role="cancel"
                txid={finalized.cancel?.txid}
                onImport={importFinalized}
                onUrImport={() => setUrDialog({ role: 'cancel', mode: 'import' })}
              />
              <div className="warning">
                Imported transactions are accepted only when Rust verifies that every input, output,
                locktime, sequence, burn, refund, and fee matches the PSBT you reviewed. ONO does
                not broadcast automatically.
              </div>
              <fieldset className="bridge-pairing">
                <legend>OPTIONAL LOCAL BROADCAST BRIDGE</legend>
                <p>{bridgeStatus}</p>
                <div>
                  <Button
                    type="button"
                    disabled={
                      busy ||
                      !bridgeSession ||
                      !finalized.primary ||
                      !finalized.replacement ||
                      !finalized.cancel
                    }
                    onClick={() => void scheduleBundle()}
                  >
                    SCHEDULE VERIFIED BUNDLE
                  </Button>
                </div>
                {Object.entries(scheduled).map(([role, value]) => (
                  <small key={role}>
                    {role.toUpperCase()} · SCHEDULE #{value.id} · {value.txid}
                  </small>
                ))}
                {bridgeSchedules.length > 0 && (
                  <div className="bridge-activity">
                    <strong>RESTART-SAFE SCHEDULES</strong>
                    {bridgeSchedules.map((item) => (
                      <div key={item.id}>
                        <span>
                          #{item.id} · {item.role.toUpperCase()} · HEIGHT {item.trigger_height} ·{' '}
                          {item.state.toUpperCase()}
                        </span>
                        {item.state === 'scheduled' && (
                          <Button
                            type="button"
                            disabled={busy}
                            onClick={() => void cancelSchedule(item.id)}
                          >
                            CANCEL SCHEDULE
                          </Button>
                        )}
                        {['halted', 'reorged'].includes(item.state) && (
                          <Button
                            type="button"
                            disabled={busy}
                            onClick={() => void recoverSchedule(item.id)}
                          >
                            REVIEW &amp; RECOVER ONLY THIS TX
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {bridgeEvents.length > 0 && (
                  <div className="bridge-events" aria-live="polite">
                    <strong>REDACTED BRIDGE EVENTS</strong>
                    {bridgeEvents.slice(-12).map((item) => (
                      <small key={item.id}>
                        {new Date(item.created_at * 1_000).toLocaleTimeString()} ·{' '}
                        {item.role?.toUpperCase() ?? 'BRIDGE'} · {item.state.toUpperCase()} ·{' '}
                        {item.message}
                      </small>
                    ))}
                  </div>
                )}
                <small>
                  Primary targets epoch start, replacement one block later, and the refund cancel at
                  its epoch +2 locktime. Scheduling is idempotent.
                </small>
              </fieldset>
              <fieldset className="content-publish">
                <legend>OPTIONAL HASH-STORE PUBLICATION</legend>
                <p>{uploadStatus}</p>
                <div className="key-actions">
                  <label>
                    CONTENT STORE
                    <select
                      value={contentStoreId}
                      onChange={(event) => setContentStoreId(event.target.value)}
                    >
                      <option value="">NO STORE CONFIGURED</option>
                      {contentStores.map((store) => (
                        <option key={store.id} value={store.id}>
                          {store.id.toUpperCase()}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    CONFIRMED AD TRANSACTION
                    <select
                      value={uploadRole}
                      onChange={(event) =>
                        setUploadRole(event.target.value as 'primary' | 'replacement')
                      }
                    >
                      <option value="primary">PRIMARY</option>
                      <option value="replacement">REPLACEMENT</option>
                    </select>
                  </label>
                </div>
                <Button
                  type="button"
                  disabled={busy || !contentStoreId || !creative || !finalized[uploadRole]}
                  onClick={() => void uploadCreative()}
                >
                  SIGN CHALLENGE AND UPLOAD EXACT CBOR
                </Button>
                <small>
                  This explicit request reveals the manifest hash to the selected store. The ad key
                  signs only the hash and confirmed txid; it is never transmitted.
                </small>
              </fieldset>
            </div>
          )}
        </Panel>
        <aside className="cost-tray">
          <span className="label">PLANNED BURN</span>
          <strong>{review.burn.toLocaleString()}</strong>
          <small>SATS · EXACT</small>
          <hr />
          <span className="label">MAXIMUM LOSS</span>
          <b>{review.maximumLoss.toLocaleString()} SATS</b>
          <span className="label">EPOCH</span>
          <b>
            {selectedEpoch === undefined
              ? 'WAITING FOR QUORUM'
              : `#${selectedEpoch.toLocaleString()}`}
          </b>
          <span className="label">NETWORK</span>
          <b>SIGNET</b>
          <span className="label">KEY CUSTODY</span>
          <b>SESSION MEMORY ONLY</b>
        </aside>
      </form>
      {bundle && urDialog && (
        <UrPsbtDialog
          role={urDialog.role}
          mode={
            urDialog.mode === 'export'
              ? {
                  kind: 'export',
                  psbt: new Uint8Array(
                    urDialog.role === 'primary'
                      ? bundle.primary_psbt
                      : urDialog.role === 'replacement'
                        ? bundle.replacement_psbt
                        : bundle.cancel_psbt,
                  ),
                }
              : { kind: 'import', onDecoded: (psbt) => acceptFinalizedBytes(urDialog.role, psbt) }
          }
          onClose={() => setUrDialog(undefined)}
        />
      )}
    </section>
  );
}

function FinalizedImport({
  role,
  txid,
  onImport,
  onUrImport,
}: {
  role: BundleRole;
  txid?: string | undefined;
  onImport: (role: BundleRole, file: File | undefined) => Promise<void>;
  onUrImport: () => void;
}) {
  return (
    <label>
      IMPORT FINALIZED {role.toUpperCase()} TRANSACTION
      <input
        type="file"
        accept=".psbt,.tx,.hex,application/octet-stream,text/plain"
        onChange={(event) => void onImport(role, event.currentTarget.files?.[0])}
      />
      <Button type="button" onClick={onUrImport}>
        IMPORT SIGNED PSBT FROM UR FRAMES
      </Button>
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
function bytesHex(value: Uint8Array): string {
  return [...value].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function sanitizedUpload(
  data: FormData,
  name: string,
  maxBytes: number,
): Promise<Uint8Array | null> {
  const value = data.get(name);
  if (!(value instanceof File) || value.size === 0) return null;
  const sanitized = await sanitizeCreativeImage(
    new Uint8Array(await value.arrayBuffer()),
    maxBytes,
  );
  return new Uint8Array(sanitized.bytes);
}
function isScope(value: string | undefined): value is Scope {
  return value !== undefined && ['hourly', 'daily', 'weekly', 'monthly'].includes(value);
}
const draftFieldNames = [
  'onion',
  'title',
  'summary',
  'description',
  'category',
  'languages',
  'tags',
  'scope',
  'burn',
  'txid',
  'signingAddress',
  'vout',
  'inputSats',
  'inputScript',
  'changeScript',
  'refundScript',
  'primaryFee',
  'replacementFee',
  'cancelFee',
];
const reviewedFieldNames = [
  'scope',
  'burn',
  'txid',
  'vout',
  'inputSats',
  'inputScript',
  'changeScript',
  'refundScript',
  'primaryFee',
  'replacementFee',
  'cancelFee',
];

function transactionReview(
  currentForm: HTMLFormElement | null,
  selectedFunding: FundingValue[],
  burnText: string,
  epoch: number | undefined,
  _revision: number,
) {
  const data = currentForm ? new FormData(currentForm) : undefined;
  const burn = unsignedBigInt(burnText) ?? 0n;
  const primaryFee = unsignedBigInt(String(data?.get('primaryFee') ?? '')) ?? 0n;
  const replacementFee = unsignedBigInt(String(data?.get('replacementFee') ?? '')) ?? 0n;
  const cancelFee = unsignedBigInt(String(data?.get('cancelFee') ?? '')) ?? 0n;
  const inputSats =
    selectedFunding.length > 0
      ? selectedFunding.reduce((sum, input) => sum + input.value_sats, 0n)
      : unsignedBigInt(String(data?.get('inputSats') ?? ''));
  const refundScript = String(data?.get('refundScript') ?? '')
    .trim()
    .toLowerCase();
  return calculateTransactionReview({
    burn,
    primaryFee,
    replacementFee,
    cancelFee,
    inputSats,
    refundScript,
    epoch,
  });
}

export function calculateTransactionReview({
  burn,
  primaryFee,
  replacementFee,
  cancelFee,
  inputSats,
  refundScript,
  epoch,
}: {
  burn: bigint;
  primaryFee: bigint;
  replacementFee: bigint;
  cancelFee: bigint;
  inputSats: bigint | undefined;
  refundScript: string;
  epoch: number | undefined;
}) {
  const feesOrdered = primaryFee > 0n && primaryFee < replacementFee && replacementFee < cancelFee;
  const maximumFee = [primaryFee, replacementFee, cancelFee].reduce(
    (maximum, fee) => (fee > maximum ? fee : maximum),
    0n,
  );
  const cancelRefund =
    inputSats !== undefined && inputSats >= cancelFee ? inputSats - cancelFee : undefined;
  return {
    burn,
    maximumFee,
    maximumLoss: burn + maximumFee,
    cancelRefund,
    refundScript,
    slots:
      epoch === undefined
        ? undefined
        : `${(epoch + 1).toLocaleString()} and ${(epoch + 2).toLocaleString()}`,
    complete:
      epoch !== undefined &&
      burn >= 1_000n &&
      feesOrdered &&
      cancelRefund !== undefined &&
      cancelRefund > 0n &&
      /^[0-9a-f]+$/.test(refundScript) &&
      refundScript.length % 2 === 0,
  };
}

function unsignedBigInt(value: string): bigint | undefined {
  return /^\d+$/.test(value) ? BigInt(value) : undefined;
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
