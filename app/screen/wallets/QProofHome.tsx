import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Image,
  Alert,
  Animated,
  Easing,
  LayoutAnimation,
  AppState,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Share,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, RadialGradient, Rect, Stop, Path } from 'react-native-svg';
import RNFS from 'react-native-fs';
import Clipboard from '@react-native-clipboard/clipboard';
import { HDSegwitBech32Wallet } from '../../class/wallets/hd-segwit-bech32-wallet';
import { randomBytes } from '../../class/rng';
import { useStorage } from '../../hooks/context/useStorage';
import { demoAddresses } from '../../blue_modules/qproof/bitcoin';
import { Connection, checkConnection, connectAutomatically, inspectPairing, QProofClient } from '../../blue_modules/qproof/client';
import { Document, verifyReceipt } from '../../blue_modules/qproof/crypto';
import { DEFAULT_SERVER } from '../../blue_modules/qproof/default-server';
import { loadConnection, openQProof, saveConnection } from '../../blue_modules/qproof/storage';
import { showFilePickerAndReadFile } from '../../blue_modules/fs';
import { unlockWithBiometrics, useBiometrics } from '../../hooks/useBiometrics';
import QRCode from '../../components/QRCode';
import QProofMainPage, { HOME_GREEN, QProofHomeLighting, QProofCardMaterial } from './QProofMainPage';
import QProofTransferIcon from './QProofTransferIcon';
import Pressable from './QProofPressable';
import QProofGlassPanel from './QProofGlassPanel';
import QProofBitcoinIcon from './QProofBitcoinIcon';

const assets = {
  logo: require('../../img/qproof-brand/logo-dark.png'),
  brandMarkDark: require('../../img/qproof-brand/mark-dark.png'),
  brandWordmarkDark: require('../../img/qproof-brand/wordmark-dark.png'),
  brandMarkLight: require('../../img/qproof-brand/mark-light.png'),
  brandWordmarkLight: require('../../img/qproof-brand/wordmark-light.png'),
  bitcoin: require('../../img/qproof-figma/bitcoin.png'),
  bitcoinType: require('../../img/qproof-figma/bitcoin-type.png'),
  wallet: require('../../img/qproof-figma/wallet.png'),
  add: require('../../img/qproof-figma/add.png'),
  more: require('../../img/qproof-figma/more.png'),
  shield: require('../../img/qproof-figma/shield.png'),
  send: require('../../img/qproof-figma/send.png'),
  receive: require('../../img/qproof-figma/receive.png'),
  pending: require('../../img/qproof-figma/pending.png'),
  close: require('../../img/qproof-figma/close.png'),
  back: require('../../img/qproof-figma/back.png'),
};
const GREEN = HOME_GREEN;
const CARD_RATIO = 85.6 / 53.98;
const CARD_WIDTH = 300;
const CARD_HEIGHT = CARD_WIDTH / CARD_RATIO;
const RAD = 22;
const btc = (sats: number) => (sats / 1e8).toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
const short = (s: string) => (s.length > 28 ? s.slice(0, 15) + '…' + s.slice(-9) : s);
const date = (value?: string) =>
  value
    ? new Date(value).toLocaleString('en-GB', {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—';
type Page =
  | 'home'
  | 'wallet'
  | 'add'
  | 'backup'
  | 'verify'
  | 'receive'
  | 'send'
  | 'review'
  | 'success'
  | 'proof'
  | 'receipt'
  | 'explorer'
  | 'transaction'
  | 'settings';
type NativeWallet = HDSegwitBech32Wallet;
type Entry = {
  txid: string;
  amount: number;
  label: string;
  wallet: NativeWallet;
  confirmed: number;
  proof?: Document;
  sent: boolean;
  fee?: number;
  time?: string;
};

const Artwork = ({ name, width, height }: { name: keyof typeof assets; width: number; height: number }) => {
  const borderRadius = name === 'logo' || name === 'bitcoin' || name.startsWith('brand') ? 0 : width / 2;
  return <Image source={assets[name]} style={{ width, height, borderRadius }} resizeMode="contain" accessibilityIgnoresInvertColors />;
};

// The light is a separate layer behind the opaque card, so the card face stays matte.
const WalletHalo = ({ dark }: { dark: boolean }) => {
  const id = 'wallet-halo-' + useId().replace(/:/g, '');
  const opacity = dark ? 0.92 : 0.28;
  return (
    <View pointerEvents="none" accessible={false} style={[s.cardBacklight, { opacity }]}>
      <Svg width="100%" height="100%" viewBox="0 0 420 310" preserveAspectRatio="none">
        <Defs>
          <RadialGradient id={id} cx="210" cy="155" rx="210" ry="155" gradientUnits="userSpaceOnUse">
            <Stop offset="0" stopColor="#53f8b2" stopOpacity="0.95" />
            <Stop offset="0.48" stopColor="#26eaa4" stopOpacity="0.78" />
            <Stop offset="0.7" stopColor="#08cfa4" stopOpacity="0.32" />
            <Stop offset="0.88" stopColor="#05b8a2" stopOpacity="0.08" />
            <Stop offset="1" stopColor="#05b8a2" stopOpacity="0" />
          </RadialGradient>
        </Defs>
        <Rect width="420" height="310" fill={'url(#' + id + ')'} />
      </Svg>
    </View>
  );
};

const SpringButton = ({
  children,
  onPress,
  disabled,
  style,
  label,
  testID,
}: {
  children: React.ReactNode;
  onPress: () => void;
  disabled?: boolean;
  style?: any;
  label: string;
  testID?: string;
}) => {
  const feedback = { opacity: disabled ? 0.4 : 1 };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      testID={testID}
      disabled={disabled}
      onPress={onPress}
      style={[style, s.press, feedback]}
    >
      {children}
    </Pressable>
  );
};

const QProofHome: React.FC = () => {
  const { wallets, walletsInitialized, addWallet, saveToDisk } = useStorage();
  const nativeWallets = wallets.filter((w): w is NativeWallet => w instanceof HDSegwitBech32Wallet);
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { isBiometricUseCapableAndEnabled } = useBiometrics();
  const [dark, setDark] = useState(true);
  useEffect(() => {
    navigation.setOptions({ statusBarStyle: dark ? 'light' : 'dark' });
  }, [dark, navigation]);
  const p = dark
    ? {
        bg: '#080a09',
        card: 'rgba(19,28,22,0.92)',
        text: '#f3f8ed',
        muted: '#a1aca3',
        line: 'rgba(222,255,223,0.10)',
        glass: '#19271d',
        soft: '#172f1c',
      }
    : {
        bg: '#f5f7f5',
        card: '#ffffff',
        text: '#14231b',
        muted: '#64736a',
        line: '#d9e1dc',
        glass: '#e7eee9',
        soft: '#e1f7eb',
      };
  const [page, setPage] = useState<Page>('home');
  const [selected, setSelected] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [connection, setConnection] = useState<Connection | null>(null);
  const [initialized, setInitialized] = useState(false);
  const [localSettings, setLocalSettings] = useState(false);
  const [localURL, setLocalURL] = useState('');
  const [serverOnline, setServerOnline] = useState(false);
  const [recipientID, setRecipientID] = useState('');
  const [destination, setDestination] = useState('');
  const [amount, setAmount] = useState('0.01');
  const [copied, setCopied] = useState(false);
  const [entry, setEntry] = useState<Entry | null>(null);
  const [txDetail, setTxDetail] = useState<Document | null>(null);
  const [receiptDetail, setReceiptDetail] = useState<Document | null>(null);
  const transactionOrigin = useRef<'home' | 'wallet'>('home');
  const proofOrigin = useRef<Page>('home');
  const [verifyIndex, setVerifyIndex] = useState(0);
  const [backupVisible, setBackupVisible] = useState(true);
  const draft = useRef<NativeWallet | null>(null);
  const clients = useRef(new Map<string, QProofClient>());
  const lock = useRef(false);
  const alive = useRef(true);
  const scroll = useRef<ScrollView>(null);
  const copiedAddress = useRef('');
  const reducedMotion = useRef(false);
  const fade = useRef(new Animated.Value(1)).current;
  const [, render] = useState(0);
  const wallet = nativeWallets.find(w => w.getID() === selected) || nativeWallets[0];
  const client = wallet && clients.current.get(wallet.getID());
  const receiver = nativeWallets.find(w => w.getID() === recipientID);
  const receiverClient = receiver && clients.current.get(receiver.getID());
  const payment = client?.state.payment;
  const surface = StyleSheet.create({
    proofBorder: { backgroundColor: p.soft, borderColor: dark ? 'rgba(167,255,88,0.16)' : '#a5dfba' },
    selectedOption: { backgroundColor: p.soft, borderColor: dark ? 'rgba(167,255,88,0.22)' : '#a5dfba' },
    selectedRecipient: { borderColor: dark ? 'rgba(167,255,88,0.24)' : GREEN },
  });
  const text = { color: p.text };
  const muted = { color: p.muted };
  const accentText = { color: dark ? GREEN : '#176c36' };
  const balance = (c?: QProofClient) => c?.outputs.filter(o => o.state === 'unspent').reduce((sum, o) => sum + o.value_sats, 0) || 0;
  const panel = { backgroundColor: p.card, borderColor: p.line };
  const balanceFace = { backgroundColor: dark ? 'transparent' : '#e8fff3' };
  const scrollPadding = { paddingBottom: ['review', 'backup', 'add', 'send'].includes(page) ? 20 : insets.bottom + 24 };
  const balancesKnown =
    nativeWallets.length > 0 &&
    nativeWallets.every(w => {
      const c = clients.current.get(w.getID());
      return c && (c.connected || c.outputs.length > 0);
    });
  const totalBalance = balancesKnown ? btc(nativeWallets.reduce((sum, w) => sum + balance(clients.current.get(w.getID())), 0)) : '—';
  const knownBalance = (c?: QProofClient) => (c && (c.connected || c.outputs.length > 0) ? btc(balance(c)) : '—');

  const go = useCallback(
    (next: Page) => {
      Keyboard.dismiss();
      setError('');
      setCopied(false);
      setPage(next);
      scroll.current?.scrollTo({ y: 0, animated: false });
      if (!reducedMotion.current) {
        fade.stopAnimation();
        fade.setValue(0);
        Animated.timing(fade, {
          toValue: 1,
          duration: 340,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }).start();
      }
    },
    [fade],
  );
  const run = async (label: string, fn: () => Promise<void>, signing = false) => {
    if (lock.current) return;
    lock.current = true;
    Keyboard.dismiss();
    setBusy(label);
    setError('');
    try {
      if (signing && (await isBiometricUseCapableAndEnabled()) && !(await unlockWithBiometrics())) return;
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      await fn();
    } catch (e) {
      if (alive.current) setError(e instanceof Error ? e.message : 'Please try again.');
    } finally {
      lock.current = false;
      if (alive.current) {
        setBusy('');
        render(n => n + 1);
      }
    }
  };
  const connectWallet = async (w: NativeWallet, conn?: Connection | null) => {
    const active = conn || connection;
    if (!active) return undefined;
    let c = clients.current.get(w.getID());
    if (c && active && (c.connection.trust.service_id !== active.trust.service_id || c.connection.url !== active.url || c.connection.token !== active.token)) {
      c.dispose(); clients.current.delete(w.getID()); c = undefined;
    }
    if (!c) {
      c = (await openQProof(w.getID(), active || undefined)) || undefined;
      if (c) clients.current.set(w.getID(), c);
    }
    return c;
  };
  const cloudConnection = async (force = false): Promise<Connection> => {
    const saved = await loadConnection('cloud') || (connection?.trust.service_id === DEFAULT_SERVER.service_id ? connection : null);
    if (!force && saved && saved.trust.service_id === DEFAULT_SERVER.service_id &&
        (!saved.expires_at || saved.expires_at > Math.floor(Date.now() / 1000) + 300))
      return { ...saved, profile: 'cloud' };
    return { ...await connectAutomatically(saved?.url || DEFAULT_SERVER.url, DEFAULT_SERVER.service_id), profile: 'cloud' };
  };
  const applyConnection = async (conn: Connection) => {
    await checkConnection(conn);
    await saveConnection(conn);
    setServerOnline(true);
    clients.current.forEach(c => c.dispose()); clients.current.clear();
    setConnection(conn);
    for (const w of nativeWallets) {
      const c = await connectWallet(w, conn);
      if (c) await c.refresh();
    }
  };
  const confirmLocal = async (conn: Connection) => {
    if (conn.trust.service_id === DEFAULT_SERVER.service_id) throw new Error('This is QProof Cloud. Choose Cloud above.');
    const accepted = await new Promise<boolean>(resolve =>
      Alert.alert('Connect to local server?',
        `${new URL(conn.url).host}\n\nServer identity\n${conn.trust.service_id}\n\nCheck this identity with your server owner. Local and cloud records are kept separately.`,
        [{ text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
         { text: 'Connect', onPress: () => resolve(true) }],
        { cancelable: true, onDismiss: () => resolve(false) }),
    );
    if (accepted) { setLocalURL(conn.url); await applyConnection({ ...conn, profile: 'local' }); }
  };
  const importConnection = async () => {
    const file = await showFilePickerAndReadFile();
    if (!file.data) return;
    const conn = await inspectPairing(JSON.parse(file.data));
    await confirmLocal(conn);
    if (typeof file.uri === 'string' && file.uri.startsWith('file://' + RNFS.CachesDirectoryPath))
      await RNFS.unlink(file.uri.replace(/^file:\/\//, ''));
  };
  const selectCloud = () => run('Connecting to QProof Cloud', async () => {
    setLocalSettings(false);
    await applyConnection(await cloudConnection());
  });
  const selectLocal = () => run('Opening local server', async () => {
    setLocalSettings(true);
    const saved = await loadConnection('local');
    if (saved) {
      setLocalURL(saved.url);
      // No await inside a conditional object literal: Hermes miscompiles it (qproof-hermes-await.test.ts).
      const expired = saved.expires_at && saved.expires_at <= Math.floor(Date.now() / 1000) + 300;
      const renewed = expired ? await connectAutomatically(saved.url, saved.trust.service_id) : null;
      const conn = renewed ? { ...renewed, profile: 'local' as const } : saved;
      await applyConnection(conn);
    }
  });
  const refresh = async () => {
    setServerOnline(false);
    if (connection && nativeWallets.length === 0) await checkConnection(connection);
    for (const w of nativeWallets) {
      const c = await connectWallet(w);
      if (c) await c.refresh();
    }
    setServerOnline(!!connection);
    render(n => n + 1);
  };
  useEffect(() => {
    alive.current = true;
    const openClients = clients.current;
    AccessibilityInfo.isReduceMotionEnabled().then(v => {
      reducedMotion.current = v;
    });
    const motion = AccessibilityInfo.addEventListener('reduceMotionChanged', v => {
      reducedMotion.current = v;
    });
    const appState = AppState.addEventListener('change', state => {
      if (state !== 'active') setBackupVisible(false);
    });
    run('Connecting', async () => {
      let conn = await loadConnection();
      if (conn?.profile) {
        const latest = await loadConnection(conn.profile);
        if (latest?.trust.service_id === conn.trust.service_id) conn = latest;
      }
      try {
        const file = RNFS.DocumentDirectoryPath + '/qproof-pairing.json';
        if (await RNFS.exists(file)) {
          conn = await inspectPairing(JSON.parse(await RNFS.readFile(file, 'utf8')));
          conn.profile = conn.trust.service_id === DEFAULT_SERVER.service_id ? 'cloud' : 'local';
          await saveConnection(conn); await RNFS.unlink(file);
        }
        if (!conn) conn = await cloudConnection();
        else {
          conn.profile ||= conn.trust.service_id === DEFAULT_SERVER.service_id ? 'cloud' : 'local';
          if (conn.expires_at && conn.expires_at <= Math.floor(Date.now() / 1000) + 300)
            conn = { ...await connectAutomatically(conn.url, conn.trust.service_id), profile: conn.profile };
        }
        if (conn) { await checkConnection(conn); await saveConnection(conn); setServerOnline(true); }
      } finally {
        if (alive.current) {
          setConnection(conn);
          setLocalSettings(conn?.profile === 'local');
          if (conn?.profile === 'local') setLocalURL(conn.url);
          setInitialized(true);
        }
      }
    });
    return () => {
      alive.current = false;
      motion.remove();
      appState.remove();
      openClients.forEach(c => c.dispose());
      openClients.clear();
    };
    // Initialization runs once; wallet initialization is handled separately below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (walletsInitialized && initialized) run('Refreshing wallets', refresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [walletsInitialized, wallets.length, initialized]);

  const entries: Entry[] = [];
  for (const w of nativeWallets) {
    const c = clients.current.get(w.getID());
    if (!c) continue;
    const grouped = new Map<string, Document[]>();
    c.outputs.forEach(o => {
      const id = o.id.split(':')[0];
      grouped.set(id, [...(grouped.get(id) || []), o]);
    });
    const transfers = c.state.receipts.filter(r => r.event.kind === 'transfers' && r.event.wallet_id === c.identity.wallet_id);
    for (const receipt of transfers) {
      const outputs: Document[] = receipt.event.result.outputs;
      const recipientOutputs = outputs.filter(o => o.wallet_id !== c.identity.wallet_id);
      if (!recipientOutputs.length) continue;
      const txid = receipt.event.authorization.request.body.txid;
      const to = nativeWallets.find(n => demoAddresses(n).address === recipientOutputs[0].address);
      const inputs: string[] = outputs[0].inputs;
      const inputCoins = inputs.map(id => c.outputs.find(o => o.id === id));
      const fee = inputCoins.every(Boolean)
        ? inputCoins.reduce((sum, o) => sum + o!.value_sats, 0) - outputs.reduce((sum, o) => sum + o.value_sats, 0)
        : undefined;
      entries.push({
        txid,
        amount: recipientOutputs.reduce((sum, o) => sum + o.value_sats, 0),
        label: to ? 'To ' + to.getLabel() : 'Sent',
        wallet: w,
        confirmed: c.transactions.find(t => t.txid === txid)?.confirmations || outputs[0].bitcoin_evidence.confirmations,
        proof: receipt,
        sent: true,
        fee,
        time: receipt.event.accepted_at,
      });
      grouped.delete(txid);
    }
    const sent = c.state.payment;
    if (sent?.stage === 'broadcast') {
      const to = nativeWallets.find(n => demoAddresses(n).address === sent.recipient);
      entries.push({
        txid: sent.txid,
        amount: sent.amount_sats,
        label: to ? 'To ' + to.getLabel() : 'Sent',
        wallet: w,
        confirmed: c.transactions.find(t => t.txid === sent.txid)?.confirmations || 0,
        sent: true,
        fee: sent.fee_sats,
        time: c.state.receipts.find(r => r.event.kind === 'bitcoin/broadcast' && r.event.authorization?.request?.body?.txid === sent.txid)
          ?.event.accepted_at,
      });
      grouped.delete(sent.txid);
    }
    grouped.forEach((outputs, txid) => {
      const proof = c.state.receipts.find(r =>
        r.event.result?.outputs?.some((o: Document) => o.id.startsWith(txid + ':') && o.wallet_id === c.identity.wallet_id),
      );
      const tx = c.transactions.find(t => t.txid === txid);
      entries.push({
        txid,
        amount: outputs.reduce((sum, o) => sum + o.value_sats, 0),
        label: 'Received',
        wallet: w,
        confirmed: tx?.confirmations || outputs[0].evidence?.confirmations || 0,
        proof,
        sent: false,
        time: proof?.event.accepted_at,
      });
    });
  }
  entries.sort((a, b) => (b.time || '').localeCompare(a.time || ''));
  const copy = (value: string) => {
    if (!reducedMotion.current) LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    Clipboard.setString(value);
    copiedAddress.current = value;
    setCopied(true);
  };
  const buttonInk = '#18210e';
  const button = (label: string, onPress: () => void, secondary = false, disabled = false, testID?: string) => (
    <SpringButton
      label={label}
      onPress={onPress}
      disabled={!!busy || disabled}
      testID={testID}
      style={[
        s.button,
        {
          backgroundColor: secondary ? p.glass : GREEN,
          borderColor: secondary ? p.line : GREEN,
        },
      ]}
    >
      <Text style={[s.buttonText, { color: secondary ? p.text : buttonInk }]}>{label}</Text>
    </SpringButton>
  );
  const pill = (value: string, positive = true) => (
    <View style={[s.pill, { backgroundColor: positive ? p.soft : p.glass }]}>
      <View style={[s.dot, { backgroundColor: positive ? GREEN : p.muted }]} />
      <Text style={[s.pillText, { color: positive ? (dark ? HOME_GREEN : '#006b35') : p.muted }]}>{value}</Text>
    </View>
  );
  const field = (label: string, value: string, onChange: (value: string) => void, placeholder: string, numeric = false) => (
    <View style={s.field}>
      <Text style={[s.label, muted]}>{label}</Text>
      <QProofGlassPanel dark={dark} style={[s.inputShell, panel]}>
        <TextInput
          accessibilityLabel={label}
          value={value}
          onChangeText={numeric ? next => onChange(next.replace(',', '.')) : onChange}
          placeholder={placeholder}
          placeholderTextColor={p.muted}
          style={[s.input, text, numeric && s.amountInput]}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType={numeric ? 'decimal-pad' : 'default'}
          returnKeyType="done"
          onSubmitEditing={Keyboard.dismiss}
        />
      </QProofGlassPanel>
    </View>
  );
  const row = (label: string, value: string, copyable = false) => (
    <View style={[s.dataRow, { borderBottomColor: p.line }]}>
      <View style={s.dataLabelRow}>
        <Text style={[s.label, muted]}>{label}</Text>
        {copyable && (
          <Pressable onPress={() => copy(value)} accessibilityRole="button" accessibilityLabel={'Copy ' + label}>
            <Text style={[s.copySmall, accentText]}>{copied ? 'Copied' : 'Copy'}</Text>
          </Pressable>
        )}
      </View>
      <Text selectable accessibilityLabel={label + ': ' + value} style={[s.rowValue, text, label === 'Receiving address' && s.codeText]}>
        {label === 'Identity' ? short(value) : value}
      </Text>
    </View>
  );
  const summaryRow = (label: string, value: string) => (
    <View style={[s.summaryRow, { borderBottomColor: p.line }]}>
      <Text style={[s.label, muted]}>{label}</Text>
      <Text style={[s.cardTitle, text]}>{value}</Text>
    </View>
  );
  const title: Record<Page, string> = {
    home: 'Wallets',
    wallet: wallet?.getLabel() || 'Wallet',
    add: 'Add Wallet',
    backup: 'Back up wallet',
    verify: 'Confirm backup',
    receive: 'Receive',
    send: 'Send',
    review: 'Review payment',
    success: 'Transfer',
    proof: 'QProof',
    receipt: 'Ownership record',
    explorer: 'Explorer',
    transaction: 'Transaction',
    settings: 'Settings',
  };
  const back = () => {
    if (busy) return;
    if (page === 'backup' || page === 'verify')
      Alert.alert('Finish your backup', 'Write down and confirm your recovery words before saving this wallet.', [
        { text: 'Continue backup' },
        {
          text: 'Discard wallet',
          style: 'destructive',
          onPress: () => {
            draft.current = null;
            go('home');
          },
        },
      ]);
    else if (page === 'review' && client?.state.payment?.stage === 'prepared')
      run('Cancelling review', async () => {
        await client.cancelPayment();
        go('send');
      });
    else if (page === 'receipt') go('proof');
    else if (page === 'proof') go(proofOrigin.current === 'proof' ? 'home' : proofOrigin.current);
    else if (page === 'explorer') go('transaction');
    else go(page === 'transaction' ? transactionOrigin.current : 'home');
  };
  const create = () =>
    run('Creating wallet', async () => {
      const w = new HDSegwitBech32Wallet();
      const entropy = await randomBytes(32);
      try {
        await w.generateFromEntropy(entropy);
      } finally {
        entropy.fill(0);
      }
      w.setLabel(name.trim() || 'My wallet');
      draft.current = w;
      setBackupVisible(true);
      setVerifyIndex(0);
      go('backup');
    });
  const finishBackup = () =>
    run('Saving wallet', async () => {
      const w = draft.current;
      if (!w) throw new Error('Create your wallet again.');
      w.setUserHasSavedExport(true);
      addWallet(w);
      await saveToDisk();
      draft.current = null;
      setSelected(w.getID());
      // New wallets can observe their empty balance before QProof registration.
      try {
        const c = await connectWallet(w, connection);
        if (c) await c.refresh();
      } catch {
        /* Offline creation still succeeds. */
      }
      go('home');
    });
  const openProof = () => {
    proofOrigin.current = page;
    go('proof');
  };
  const enable = () =>
    run(
      'Creating QProof identity',
      async () => {
        if (!wallet || !connection) throw new Error('Connect your QProof server in Settings first.');
        if (page !== 'proof') proofOrigin.current = page;
        const c = await connectWallet(wallet, connection);
        if (!c) throw new Error('Identity could not be created');
        await c.register();
        if (c.state.funded.length) await c.prove(wallet);
        go('proof');
      },
      true,
    );
  const startSend = (sender?: NativeWallet) => {
    if (!sender) return;
    setSelected(sender.getID());
    const alternate = nativeWallets.find(w => w.getID() !== sender.getID());
    setRecipientID(alternate?.getID() || '');
    setDestination(alternate ? demoAddresses(alternate).address : '');
    setAmount('0.01');
    go('send');
  };
  const send = () => startSend(wallet);
  const review = () =>
    run(
      'Preparing payment',
      async () => {
        if (!client || !wallet || !receiver || !receiverClient?.registered || destination !== demoAddresses(receiver).address)
          throw new Error('Choose a receiving wallet with QProof enabled.');
        if (!/^\d+(?:\.\d{1,8})?$/.test(amount)) throw new Error('Enter an amount with up to eight decimal places.');
        const sats = Math.round(Number(amount) * 1e8);
        if (sats < 10000 || sats > 100000000) throw new Error('Enter an amount between 0.0001 and 1 tBTC.');
        if (client.state.payment?.stage === 'prepared') await client.cancelPayment();
        await client.prepare(wallet, destination, sats, receiverClient.identity.wallet_id);
        go('review');
      },
      true,
    );
  const confirm = () =>
    run(
      'Signing and sending',
      async () => {
        if (!client || !wallet) return;
        const target = nativeWallets.find(w => demoAddresses(w).address === client.state.payment?.recipient);
        const targetClient = target && clients.current.get(target.getID());
        if (!target || !targetClient) throw new Error('Unlock the receiving wallet to continue.');
        if (client.state.payment?.stage === 'prepared') await client.broadcast();
        go('success');
        setBusy('Waiting for confirmations');
        await client.confirm(wallet, { client: targetClient, wallet: target });
        await refresh();
      },
      true,
    );
  const openTransaction = (e: Entry) =>
    run('Loading transaction', async () => {
      const c = clients.current.get(e.wallet.getID());
      if (!c) return;
      const data = await c.get('/v1/bitcoin/transactions/' + e.txid);
      transactionOrigin.current = page === 'wallet' ? 'wallet' : 'home';
      setTxDetail(data.transaction);
      setEntry(e);
      setSelected(e.wallet.getID());
      go('transaction');
    });
  const homeAccent = HOME_GREEN;
  const transactionList = (list: Entry[]) =>
    list.length ? (
      list.map((e, index) => (
        <Pressable
          key={e.wallet.getID() + e.txid + index}
          onPress={() => openTransaction(e)}
          disabled={!!busy}
          accessibilityRole="button"
          accessibilityLabel={`${e.label}, ${btc(e.amount)} test bitcoin, ${e.confirmed} confirmations`}
          style={[
            s.transaction,
            page === 'home' && dark && s.compactTransaction,
            { borderBottomColor: p.line },
            index === list.length - 1 && s.lastTransaction,
          ]}
        >
          <View style={s.transactionIcon}>
            {dark && e.confirmed ? (
              <QProofTransferIcon sent={e.sent} color="#d9dfd7" />
            ) : (
              <Artwork name={!e.confirmed ? 'pending' : e.sent ? 'send' : 'receive'} width={24} height={24} />
            )}
          </View>
          <View style={s.flex}>
            <Text style={[s.transactionTitle, text]} numberOfLines={1}>
              {e.label}
            </Text>
            <Text style={[s.small, muted]}>
              {e.wallet.getLabel()} · {e.confirmed ? 'Confirmed' : 'Pending'}
            </Text>
          </View>
          <View style={s.transactionAmount}>
            <Text style={[s.transactionValue, { color: e.sent ? p.text : dark ? (page === 'home' ? homeAccent : HOME_GREEN) : '#007639' }]}>
              {e.sent ? '−' : '+'}
              {btc(e.amount)}
            </Text>
            <Text style={[s.tiny, muted]}>tBTC</Text>
          </View>
          {e.proof && <Artwork name="shield" width={18} height={18} />}
        </Pressable>
      ))
    ) : (
      <QProofGlassPanel dark={dark} style={[s.empty, panel]}>
        <Text style={[s.cardTitle, text]}>Your story starts here</Text>
        <Text style={[s.body, muted]}>Receive your first payment to see it here.</Text>
      </QProofGlassPanel>
    );

  const walletCard = (w: NativeWallet, index: number) => {
    const c = clients.current.get(w.getID());
    const active = w.getID() === wallet?.getID();
    const green = index % 2 === 0;
    const cardColors = {
      title: dark ? '#d6eee1' : '#234d37',
      dot: GREEN,
      balance: dark ? '#effff7' : '#0d3822',
      muted: dark ? '#9ebbad' : '#50755e',
    };
    const cardFace = { backgroundColor: dark ? (green ? '#0d241c' : '#10211d') : green ? '#e8fff3' : '#e9f6f0' };
    return (
      <SpringButton
        key={w.getID()}
        label={'Open ' + w.getLabel()}
        onPress={() => {
          setSelected(w.getID());
          go('wallet');
        }}
        style={s.walletCardGlow}
      >
        <View style={[s.walletCard, cardFace]}>
          <View style={s.walletCardInner}>
            <View style={s.row}>
              <Text style={[s.walletLabel, { color: cardColors.title }]} numberOfLines={1}>
                {w.getLabel()}
              </Text>
              {active && <View style={[s.selectedDot, { backgroundColor: cardColors.dot }]} />}
            </View>
            <View style={s.balanceRow}>
              <Text style={[s.balance, { color: cardColors.balance }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.65}>
                {knownBalance(c)}
              </Text>
              <Text style={[s.balanceUnit, { color: cardColors.muted }]}>tBTC</Text>
            </View>
            <View style={s.cardBottom}>
              <Text style={[s.small, { color: cardColors.muted }]}>
                {c?.connected ? 'Available' : c?.outputs.length ? 'Last verified' : c ? 'Unavailable' : 'Connect QProof'}
              </Text>
              {c?.registered && (
                <View style={s.cardBrand} accessibilityLabel="QProof identity active">
                  <Artwork name={dark ? 'brandMarkDark' : 'brandMarkLight'} width={17.951} height={15.9646} />
                  <Artwork name={dark ? 'brandWordmarkDark' : 'brandWordmarkLight'} width={56.379} height={13.0926} />
                </View>
              )}
            </View>
          </View>
        </View>
      </SpringButton>
    );
  };

  return (
    <KeyboardAvoidingView style={[s.root, { backgroundColor: p.bg }]} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <StatusBar barStyle={dark ? 'light-content' : 'dark-content'} />
      {dark && (
        <QProofHomeLighting
          top={insets.top + 72 + (page === 'wallet' ? 22 : 0)}
          intensity={page === 'home' || page === 'wallet' ? 1 : 0.18}
        />
      )}
      <View style={[s.top, { paddingTop: insets.top + 8 }]}>
        <View style={s.header}>
          {page !== 'home' && (
            <SpringButton label="Back" onPress={back} disabled={!!busy} style={[s.iconButton, s.backSurface]}>
              <Artwork name={page === 'add' ? 'close' : 'back'} width={24} height={24} />
            </SpringButton>
          )}
          <Text style={[s.headerTitle, text]}>{title[page]}</Text>
          <View style={s.flex} />
          {!!busy && <ActivityIndicator size="small" color={GREEN} accessibilityLabel={busy} />}
          {page === 'explorer' && <View>{pill(connection?.profile === 'local' ? 'Local · Regtest' : 'Cloud · Regtest', false)}</View>}
          {page === 'home' && (
            <SpringButton
              label="Add Wallet"
              onPress={() => {
                setName('');
                go('add');
              }}
              style={s.iconButton}
            >
              <Artwork name="add" width={24} height={24} />
            </SpringButton>
          )}
          {(page === 'home' || page === 'wallet') && (
            <SpringButton label="Settings" onPress={() => go('settings')} style={s.iconButton}>
              <Artwork name="more" width={20} height={20} />
            </SpringButton>
          )}
        </View>
      </View>
      {!!error && (
        <View style={[s.error, panel]} accessibilityRole="alert">
          <Text style={[s.body, text]}>{error}</Text>
        </View>
      )}
      <ScrollView
        key={page}
        ref={scroll}
        style={s.flex}
        contentContainerStyle={[s.content, page !== 'home' && s.pageContent, scrollPadding]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <Animated.View
          collapsable={false}
          style={{ opacity: fade, transform: [{ translateY: fade.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) }] }}
        >
          {page === 'home' && dark && (
            <QProofMainPage
              wallets={nativeWallets.map(w => {
                const c = clients.current.get(w.getID());
                return {
                  id: w.getID(),
                  label: w.getLabel(),
                  balance: knownBalance(c),
                  connected: !!c?.connected,
                  registered: !!c?.registered,
                };
              })}
              selectedId={wallet?.getID()}
              transactions={transactionList(entries)}
              onSelect={setSelected}
              onOpen={id => {
                setSelected(id);
                go('wallet');
              }}
              onReceive={id => {
                setSelected(id);
                go('receive');
              }}
              onSend={id => startSend(nativeWallets.find(w => w.getID() === id))}
              onAdd={() => {
                setName('');
                go('add');
              }}
              renderBrand={() => (
                <View style={s.cardBrand}>
                  <Artwork name="brandMarkDark" width={17.951} height={15.9646} />
                  <Artwork name="brandWordmarkDark" width={56.379} height={13.0926} />
                </View>
              )}
            />
          )}
          {page === 'home' && !dark && (
            <>
              <View style={s.totalHero}>
                <Text style={[s.totalLabel, muted]}>
                  {balancesKnown && nativeWallets.some(w => !clients.current.get(w.getID())?.connected)
                    ? 'Last verified balance'
                    : 'Total balance'}
                </Text>
                <Text style={[s.totalBalance, text]} adjustsFontSizeToFit numberOfLines={1} minimumFontScale={0.6}>
                  {totalBalance}
                </Text>
                <View style={s.totalMeta}>
                  <Text style={[s.totalUnit, muted]}>tBTC</Text>
                  <View style={[s.metaSeparator, { backgroundColor: p.line }]} />
                  <Text style={[s.small, muted]}>
                    {nativeWallets.length} {nativeWallets.length === 1 ? 'wallet' : 'wallets'}
                  </Text>
                  <View>{pill(connection?.profile === 'local' ? 'Local · Regtest' : 'Cloud · Regtest', false)}</View>
                </View>
              </View>
              <View style={s.carousel}>
                <View pointerEvents="none" style={s.carouselLight}>
                  <WalletHalo dark={dark} />
                </View>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.carouselContent}>
                  {nativeWallets.map(walletCard)}
                  <SpringButton
                    label="Add another wallet"
                    onPress={() => {
                      setName('');
                      go('add');
                    }}
                    style={[s.addCard, panel]}
                  >
                    <Artwork name="add" width={24} height={24} />
                    <Text style={[s.cardTitle, text]}>Add wallet</Text>
                    <Text style={[s.small, muted]}>A fresh start.</Text>
                  </SpringButton>
                </ScrollView>
              </View>
              <QProofGlassPanel dark={dark} style={[s.activityPanel, panel]}>
                <View style={s.activityHeading}>
                  <Text style={[s.sectionTitle, text]}>Transactions</Text>
                  <Text style={[s.small, muted]}>{entries.length ? 'All wallets' : ''}</Text>
                </View>
                {transactionList(entries)}
              </QProofGlassPanel>
              {!connection && (
                <QProofGlassPanel dark={dark} style={[s.infoCard, panel]}>
                  <Text style={[s.cardTitle, text]}>Connect your QProof server</Text>
                  <Text style={[s.body, muted]}>Your wallet stays on your phone. Connect to record and verify ownership.</Text>
                  {button('Set up connection', () => go('settings'), true)}
                </QProofGlassPanel>
              )}
            </>
          )}
          {page === 'wallet' && wallet && (
            <>
              <View style={s.intro}>
                <Text style={[s.label, muted]}>Bitcoin wallet</Text>
                <View>{pill(connection?.profile === 'local' ? 'Local · Regtest' : 'Cloud · Regtest', false)}</View>
              </View>
              <View style={s.balanceGlow}>
                {!dark && <WalletHalo dark={false} />}
                <View style={[s.balancePanel, balanceFace]}>
                  {dark && <QProofCardMaterial />}
                  <View style={s.balancePanelContent}>
                    <Text style={[s.label, dark ? s.cardMuted : muted]}>
                      {client?.connected ? 'Available balance' : client?.outputs.length ? 'Last verified balance' : 'Balance unavailable'}
                    </Text>
                    <View style={s.balancePanelValue}>
                      <Text style={[s.bigBalance, text]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.65}>
                        {knownBalance(client)}
                      </Text>
                      <Text style={[s.balanceUnit, dark ? s.cardMuted : muted]}>tBTC</Text>
                    </View>
                    <View style={s.row}>
                      {pill(client?.registered ? 'QProof identity active' : 'QProof not set up', !!client?.registered)}
                    </View>
                  </View>
                </View>
              </View>
              <View style={s.walletActions}>
                <SpringButton label="Receive" onPress={() => go('receive')} style={s.walletAction}>
                  <View style={[s.actionCircle, panel]}>
                    <QProofTransferIcon sent={false} color={p.text} size={21} />
                  </View>
                  <Text style={[s.actionLabel, text]}>Receive</Text>
                </SpringButton>
                <SpringButton label="Send" onPress={send} disabled={!client?.connected || !balance(client)} style={s.walletAction}>
                  <View style={[s.actionCircle, surface.proofBorder]}>
                    <QProofTransferIcon sent color={p.text} size={21} />
                  </View>
                  <Text style={[s.actionLabel, text]}>Send</Text>
                </SpringButton>
              </View>
              <Pressable
                style={[s.proofCard, panel]}
                onPress={openProof}
                accessibilityRole="button"
                accessibilityLabel="Open QProof ownership"
              >
                <Artwork name="shield" width={18} height={18} />
                <View style={s.flex}>
                  <Text style={[s.cardTitle, text]}>Ownership, with proof.</Text>
                  <Text style={[s.small, muted]}>
                    {client?.registered ? 'View your verified records' : 'Set up your post-quantum identity'}
                  </Text>
                </View>
                <Text style={[s.chevron, muted]}>›</Text>
              </Pressable>
              <QProofGlassPanel dark={dark} style={[s.activityPanel, panel]}>
                <View style={s.activityHeading}>
                  <Text style={[s.sectionTitle, text]}>Activity</Text>
                </View>
                {transactionList(entries.filter(e => e.wallet.getID() === wallet.getID()))}
              </QProofGlassPanel>
            </>
          )}
          {page === 'add' && (
            <>
              <View style={s.introMark}>
                <Artwork name={dark ? 'brandMarkDark' : 'brandMarkLight'} width={32} height={29} />
              </View>
              <Text style={[s.pageTitle, text]}>A wallet of your own.</Text>
              <Text style={[s.body, muted]}>Create a Bitcoin wallet. Your keys stay on this phone.</Text>
              {field('Name', name, setName, 'My second wallet')}
              <Text style={[s.label, muted]}>TYPE</Text>
              <QProofGlassPanel dark={dark} style={[s.typeCard, surface.selectedOption]}>
                <QProofBitcoinIcon />
                <View style={s.flex}>
                  <Text style={[s.cardTitle, text]}>Bitcoin</Text>
                  <Text style={[s.small, muted]}>Native SegWit · 24 recovery words</Text>
                </View>
                <Text style={[s.check, accentText]}>✓</Text>
              </QProofGlassPanel>
              <View style={s.spacer} />
              <Text style={[s.footnote, muted]}>QProof identity is set up separately after your wallet backup.</Text>
            </>
          )}
          {page === 'backup' && draft.current && (
            <>
              <View style={[s.centerHero, s.backupHero]}>
                <Artwork name={dark ? 'brandMarkDark' : 'brandMarkLight'} width={32} height={29} />
                <Text style={[s.pageTitle, s.backupTitle, text]}>Your wallet is ready.</Text>
                <Text style={[s.centerBody, muted]}>Write down these 24 words in order. They are the backup for your Bitcoin wallet.</Text>
              </View>
              {backupVisible ? (
                <View style={s.wordGrid}>
                  {draft.current
                    .getSecret()
                    .split(' ')
                    .map((word, i) => (
                      <View key={i} style={[s.word, panel]}>
                        <Text style={[s.wordNumber, muted]}>{i + 1}</Text>
                        <Text style={[s.wordText, text]}>{word}</Text>
                      </View>
                    ))}
                </View>
              ) : (
                <QProofGlassPanel dark={dark} style={[s.empty, panel]}>
                  <Text style={[s.cardTitle, text]}>Recovery words hidden</Text>
                  {button(
                    'Reveal recovery words',
                    () =>
                      run(
                        'Unlocking',
                        async () => {
                          if (!reducedMotion.current) LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
                          setBackupVisible(true);
                        },
                        true,
                      ),
                    true,
                  )}
                </QProofGlassPanel>
              )}
              <Text style={[s.footnote, muted]}>Keep these words offline. Never share them.</Text>
            </>
          )}
          {page === 'verify' &&
            draft.current &&
            (() => {
              const words = draft.current.getSecret().split(' ');
              const indexes = [3, 11, 21];
              const at = indexes[verifyIndex];
              const choices = [words[(at + 7) % 24], words[at], words[(at + 13) % 24]].sort();
              return (
                <>
                  <View style={s.centerHero}>
                    <Artwork name={dark ? 'brandMarkDark' : 'brandMarkLight'} width={32} height={29} />
                    <Text style={[s.pageTitle, text]}>One last check.</Text>
                    <Text style={[s.centerBody, muted]}>Select word {at + 1} from your recovery phrase.</Text>
                    <View>{pill(`${verifyIndex + 1} of 3`, false)}</View>
                  </View>
                  {choices.map((word, i) => (
                    <View key={word + i}>
                      {button(
                        word,
                        () => {
                          if (word !== words[at]) {
                            setError('That word does not match. Check your written backup.');
                            return;
                          }
                          setError('');
                          if (verifyIndex < 2) {
                            if (!reducedMotion.current) LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
                            setVerifyIndex(v => v + 1);
                          } else finishBackup();
                        },
                        true,
                      )}
                    </View>
                  ))}
                </>
              );
            })()}
          {page === 'receive' && wallet && (
            <>
              <View style={s.centerHero}>
                <Text style={[s.pageTitle, text]}>Receive into {wallet.getLabel()}.</Text>
                <Text style={[s.centerBody, muted]}>Share this address to receive a payment.</Text>
                <View>{pill(connection?.profile === 'local' ? 'Local · Regtest' : 'Cloud · Regtest', false)}</View>
              </View>
              <QProofGlassPanel dark={dark} style={[s.receiveCard, panel]}>
                <View style={s.qr}>
                  <QRCode
                    value={demoAddresses(wallet).address}
                    size={216}
                    foregroundColor="#14251a"
                    isLogoRendered={false}
                    isMenuAvailable={false}
                  />
                </View>
                <Text selectable style={[s.address, text]}>
                  {demoAddresses(wallet).address}
                </Text>
              </QProofGlassPanel>
              {button(copied ? 'Address copied' : 'Copy address', () => copy(demoAddresses(wallet).address))}
              {button('Share address', () => Share.share({ message: demoAddresses(wallet).address }).then(() => {}), true)}
            </>
          )}
          {page === 'send' && (
            <>
              <Text style={[s.pageTitle, text]}>Where to?</Text>
              <Text style={[s.body, muted]}>Choose a wallet, or paste its receiving address.</Text>
              <Text style={[s.label, muted]}>YOUR WALLETS</Text>
              {nativeWallets
                .filter(w => w.getID() !== wallet?.getID())
                .map(w => (
                  <SpringButton
                    key={w.getID()}
                    label={'Send to ' + w.getLabel()}
                    onPress={() => {
                      setRecipientID(w.getID());
                      setDestination(demoAddresses(w).address);
                    }}
                    style={[s.recipient, panel, recipientID === w.getID() && surface.selectedRecipient]}
                  >
                    <View style={s.recipientInner}>
                      <QProofBitcoinIcon />
                      <View style={s.flex}>
                        <Text style={[s.cardTitle, text]}>{w.getLabel()}</Text>
                        <Text style={[s.small, muted]}>{short(demoAddresses(w).address)}</Text>
                      </View>
                      {recipientID === w.getID() && <Text style={[s.check, accentText]}>✓</Text>}
                    </View>
                  </SpringButton>
                ))}
              {field(
                'Receiving address',
                destination,
                v => {
                  setDestination(v.trim());
                  const match = nativeWallets.find(item => demoAddresses(item).address === v.trim());
                  setRecipientID(match?.getID() || '');
                },
                'bcrt1…',
              )}
              <Pressable
                onPress={async () => {
                  const value = copiedAddress.current || (await Clipboard.getString());
                  setDestination(value);
                  setRecipientID(nativeWallets.find(w => demoAddresses(w).address === value)?.getID() || '');
                }}
                accessibilityRole="button"
                accessibilityLabel="Paste address"
              >
                <Text style={[s.copySmall, accentText]}>Paste address</Text>
              </Pressable>
              {field('Amount · tBTC', amount, setAmount, '0.01', true)}
              <Text style={[s.small, muted]}>Available: {btc(balance(client))} tBTC</Text>
              <View style={s.spacer} />
              {receiver && !receiverClient?.registered && (
                <Text style={[s.footnote, muted]}>Enable QProof in the receiving wallet before this transfer.</Text>
              )}
            </>
          )}
          {page === 'review' && payment && (
            <>
              <Text style={[s.eyebrow, muted]}>YOU SEND</Text>
              <Text style={[s.sendAmount, text]}>
                {btc(payment.amount_sats)} <Text style={[s.balanceUnit, muted]}>tBTC</Text>
              </Text>
              <QProofGlassPanel dark={dark} style={[s.detailCard, panel]}>
                {summaryRow('From', wallet?.getLabel() || '')}
                {summaryRow('To', receiver?.getLabel() || short(payment.recipient))}
                {row('Receiving address', payment.recipient, true)}
                {summaryRow('Network fee', btc(payment.fee_sats) + ' tBTC')}
                {summaryRow('Total', btc(payment.amount_sats + payment.fee_sats) + ' tBTC')}
              </QProofGlassPanel>
              <View style={s.quietNote}>
                <Artwork name="shield" width={18} height={18} />
                <Text style={[s.body, s.flex, muted]}>Signed on this phone. Ownership proof continues after confirmation.</Text>
              </View>
            </>
          )}
          {page === 'success' && payment && (
            <>
              <View style={s.centerHero}>
                <Animated.View
                  style={[
                    s.successIcon,
                    {
                      backgroundColor: p.soft,
                      transform: [{ scale: fade.interpolate({ inputRange: [0, 0.8, 1], outputRange: [0.84, 1.025, 1] }) }],
                    },
                  ]}
                >
                  <Svg width={34} height={34} viewBox="0 0 32 32">
                    <Path
                      d="M7 16l6 6L26 9"
                      fill="none"
                      stroke={dark ? GREEN : '#176c36'}
                      strokeWidth={2.2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </Svg>
                </Animated.View>
                <Text style={[s.pageTitle, text]}>Payment sent.</Text>
                <Text style={[s.sendAmount, text]}>
                  {btc(payment.amount_sats)} <Text style={[s.balanceUnit, muted]}>tBTC</Text>
                </Text>
                <View>{pill(payment.stage === 'complete' ? 'Confirmed' : 'Pending', payment.stage === 'complete')}</View>
              </View>
              <QProofGlassPanel dark={dark} style={[s.detailCard, panel]}>
                {row('To', nativeWallets.find(w => demoAddresses(w).address === payment.recipient)?.getLabel() || payment.recipient)}
                {row('Transaction ID', payment.txid, true)}
                {row('QProof', payment.stage === 'complete' ? 'Ownership record verified' : 'Waiting for confirmation')}
              </QProofGlassPanel>
              {button('Back to wallets', () => go('home'))}
              {!busy && payment.stage === 'broadcast' && button('Check confirmation', confirm, true)}
            </>
          )}
          {page === 'proof' && wallet && (
            <>
              <View style={s.centerHero}>
                <Artwork name="shield" width={18} height={18} />
                <Text style={[s.pageTitle, text]}>Ownership, on record.</Text>
                <Text style={[s.centerBody, muted]}>A signed link between your Bitcoin address and your post-quantum identity.</Text>
                <View>{pill(client?.registered ? 'Identity verified' : 'Not set up', !!client?.registered)}</View>
              </View>
              {!client?.registered ? (
                button('Set up QProof', enable, false, !connection)
              ) : (
                <>
                  <QProofGlassPanel dark={dark} style={[s.detailCard, panel]}>
                    {summaryRow('Signature', 'ML-DSA-65')}
                    {row('Identity', client.identity.wallet_id, true)}
                    {summaryRow('Verified records', String(client.state.receipts.length))}
                    {summaryRow('Last recorded', date(client.state.receipts.at(-1)?.event.accepted_at))}
                  </QProofGlassPanel>
                  <Text style={[s.sectionTitle, text]}>Ownership records</Text>
                  {client.state.receipts
                    .slice()
                    .reverse()
                    .map(r => (
                      <Pressable
                        key={r.event.sequence}
                        accessibilityRole="button"
                        accessibilityLabel={'Open ownership record ' + r.event.sequence}
                        onPress={() => {
                          setReceiptDetail(r);
                          go('receipt');
                        }}
                      >
                        <QProofGlassPanel dark={dark} style={[s.proofRecord, panel]}>
                          <View style={s.row}>
                            <Artwork name="shield" width={18} height={18} />
                            <Text style={[s.cardTitle, text]}>
                              {(
                                {
                                  wallets: 'Identity created',
                                  claims: 'Address ownership',
                                  transfers: 'Ownership continued',
                                  'bitcoin/broadcast': 'Payment broadcast',
                                } as Record<string, string>
                              )[r.event.kind] || r.event.kind}
                            </Text>
                          </View>
                          <Text style={[s.small, muted]}>{date(r.event.accepted_at)}</Text>
                          <Text style={[s.small, accentText]}>
                            {verifyReceipt(r, client.connection.trust.public_key)
                              ? 'Signature and inclusion verified'
                              : 'Verification failed'}
                          </Text>
                        </QProofGlassPanel>
                      </Pressable>
                    ))}
                  {client.state.funded.some(coin => !client.outputs.some(o => o.id === coin.txid + ':' + coin.vout)) &&
                    button(
                      'Record address ownership',
                      () =>
                        run('Recording ownership', async () => {
                          await client.prove(wallet);
                        }),
                      false,
                    )}
                  {button(
                    'Export public proofs',
                    () =>
                      Share.share({
                        message: JSON.stringify(
                          {
                            format: 'qproof-bluewallet-proof-bundle-v1',
                            network: 'regtest',
                            trust: client.connection.trust,
                            receipts: client.state.receipts,
                          },
                          null,
                          2,
                        ),
                      }).then(() => {}),
                    true,
                  )}
                </>
              )}
              <Text style={[s.footnote, muted]}>
                Your Bitcoin recovery words and QProof identity are separate. These records do not change Bitcoin’s signature rules.
              </Text>
            </>
          )}
          {page === 'receipt' &&
            receiptDetail &&
            client &&
            (() => {
              const valid = verifyReceipt(receiptDetail, client.connection.trust.public_key);
              const labels: Record<string, string> = {
                wallets: 'Identity created',
                claims: 'Address ownership',
                transfers: 'Ownership continued',
                'bitcoin/broadcast': 'Payment broadcast',
              };
              return (
                <>
                  <View style={s.centerHero}>
                    <Artwork name="shield" width={18} height={18} />
                    <Text style={[s.pageTitle, text]}>{labels[receiptDetail.event.kind] || 'Ownership record'}</Text>
                    <View>{pill(valid ? 'Cryptographically verified' : 'Verification failed', valid)}</View>
                  </View>
                  <QProofGlassPanel dark={dark} style={[s.detailCard, panel]}>
                    {summaryRow('Recorded', date(receiptDetail.event.accepted_at))}
                    {summaryRow('QProof block', String(receiptDetail.block.header.height))}
                    {summaryRow('Signature', 'ML-DSA-65')}
                    {summaryRow('Inclusion proof', valid ? 'Verified' : 'Failed')}
                    {row('Block fingerprint', short(receiptDetail.block.hash), false)}
                  </QProofGlassPanel>
                  <Text style={[s.body, muted]}>
                    This phone verified the service signature and the record’s inclusion in its signed QProof block.
                  </Text>
                  {button(copied ? 'Record copied' : 'Copy public record', () => copy(JSON.stringify(receiptDetail)), true)}
                </>
              );
            })()}
          {page === 'explorer' && entry && txDetail && (
            <>
              <QProofGlassPanel dark={dark} style={[s.explorerStats, panel]}>
                <View>
                  <Text style={[s.statNumber, accentText]}>{txDetail.confirmations}</Text>
                  <Text style={[s.small, muted]}>Confirmations</Text>
                </View>
                <View style={[s.verticalLine, { backgroundColor: p.line }]} />
                <View>
                  <Text style={[s.statNumber, text]}>{txDetail.vsize}</Text>
                  <Text style={[s.small, muted]}>Virtual bytes</Text>
                </View>
              </QProofGlassPanel>
              <QProofGlassPanel dark={dark} style={[s.detailCard, panel]}>
                {row('Transaction ID', entry.txid, true)}
                {summaryRow('Block', txDetail.block_hash ? short(txDetail.block_hash) : 'Awaiting confirmation')}
                {summaryRow('Inputs · Outputs', `${txDetail.inputs.length} · ${txDetail.output_count}`)}
              </QProofGlassPanel>
              <View style={s.sectionHeading}>
                <Text style={[s.sectionTitle, text]}>Outputs</Text>
              </View>
              {txDetail.outputs.map((output: Document) => (
                <QProofGlassPanel dark={dark} key={output.vout} style={[s.proofRecord, panel]}>
                  <View style={s.row}>
                    <Text style={[s.small, muted]}>Output {output.vout + 1}</Text>
                    <View style={s.flex} />
                    <Text style={[s.cardTitle, text]}>{btc(output.value_sats)} tBTC</Text>
                  </View>
                  <Text style={[s.codeText, muted]} selectable>
                    {output.address || 'Script output'}
                  </Text>
                </QProofGlassPanel>
              ))}
              {txDetail.outputs_truncated && <Text style={[s.footnote, muted]}>Showing the first outputs in this transaction.</Text>}
            </>
          )}
          {page === 'transaction' && entry && (
            <>
              <View style={[s.centerHero, s.transactionHero]}>
                <View style={[s.transactionHeroIcon, { backgroundColor: p.soft }]}>
                  <QProofTransferIcon sent={entry.sent} color={GREEN} size={27} />
                </View>
                <Text style={[s.sendAmount, s.transactionHeroAmount, text]}>
                  {entry.sent ? '−' : '+'}
                  {btc(entry.amount)} <Text style={[s.balanceUnit, muted]}>tBTC</Text>
                </Text>
                <View style={s.metaRow}>
                  <View>{pill(entry.confirmed + ' confirmations', entry.confirmed > 0)}</View>
                  <View>{pill(connection?.profile === 'local' ? 'Local · Regtest' : 'Cloud · Regtest', false)}</View>
                </View>
                <Text style={[s.small, muted]}>{date(entry.time)}</Text>
              </View>
              {txDetail && button('View in explorer', () => go('explorer'), true)}
              <QProofGlassPanel dark={dark} style={[s.detailCard, panel]}>
                {summaryRow('Wallet', entry.wallet.getLabel())}
                {row('Transaction ID', entry.txid, true)}
                {summaryRow(
                  'Network fee',
                  (entry.fee ?? txDetail?.fee_sats) == null ? '—' : btc((entry.fee ?? txDetail?.fee_sats) || 0) + ' tBTC',
                )}
              </QProofGlassPanel>
              {entry.proof && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="View ownership proof"
                  onPress={openProof}
                  style={[s.proofCard, panel, s.transactionProofCard]}
                >
                  <Artwork name="shield" width={18} height={18} />
                  <View style={s.flex}>
                    <Text style={[s.cardTitle, text]}>QProof verified</Text>
                    <Text style={[s.small, muted]}>View ownership record</Text>
                  </View>
                  <Text style={[s.chevron, muted]}>›</Text>
                </Pressable>
              )}
              {txDetail && button('Share transaction', () => Share.share({ message: entry.txid }).then(() => {}), true)}
            </>
          )}
          {page === 'settings' && (
            <>
              <Text style={[s.pageTitle, text]}>Make it yours.</Text>
              <QProofGlassPanel dark={dark} style={[s.detailCard, panel]}>
                <View style={s.settingRow}>
                  <View>
                    <Text style={[s.cardTitle, text]}>Appearance</Text>
                    <Text style={[s.small, muted]}>{dark ? 'Dark' : 'Light'}</Text>
                  </View>
                  {button(dark ? 'Light' : 'Dark', () => setDark(v => !v), true)}
                </View>
              </QProofGlassPanel>
              <QProofGlassPanel dark={dark} style={[s.infoCard, panel]}>
                <Text style={[s.cardTitle, text]}>Server connection</Text>
                <Text style={[s.body, muted]}>{connection?.profile === 'local' ? 'Local server' : 'QProof Cloud'} · {connection ? new URL(connection.url).host : new URL(DEFAULT_SERVER.url).host}</Text>
                {pill(serverOnline ? 'Connected' : 'Offline', serverOnline)}
                <View style={[s.settingRow, { gap: 12 }]}>
                  {button('Cloud', selectCloud, connection?.profile === 'local', false, 'QProofUseCloud')}
                  {button('Local', selectLocal, connection?.profile !== 'local', false, 'QProofUseLocal')}
                </View>
                {connection?.profile !== 'local' && button('Reconnect', () => run('Connecting', async () => applyConnection(await cloudConnection(true))), true)}
                {localSettings && <>
                  {field('Local server address', localURL, setLocalURL, Platform.OS === 'android' ? 'http://10.0.2.2:8795' : 'http://127.0.0.1:8795')}
                  <Text style={[s.small, muted]}>On a phone, use a secure address reachable on your Wi-Fi. Simulator can use the computer’s local address.</Text>
                  {button('Connect to local server', () => run('Connecting', async () => confirmLocal(await connectAutomatically(localURL.trim()))), false, !localURL.trim(), 'QProofConnectLocal')}
                  {button('Import local connection file', () => run('Connecting', importConnection), true)}
                  {connection?.profile === 'local' && button('Refresh connection', () => run('Connecting', refresh), true)}
                </>}
              </QProofGlassPanel>
              {wallet && (
                <QProofGlassPanel dark={dark} style={[s.infoCard, panel]}>
                  <Text style={[s.cardTitle, text]}>{wallet.getLabel()}</Text>
                  {button('Open wallet', () => go('wallet'), true)}
                  {!client?.registered && button('Set up QProof', enable, false, !connection)}
                  {client?.registered &&
                    button(
                      'Add test funds',
                      () =>
                        run('Receiving test funds', async () => {
                          await client.fund(wallet, 250000000);
                          await client.prove(wallet);
                          await refresh();
                          go('wallet');
                        }),
                      true,
                    )}
                  {button(
                    'Wallet settings',
                    () =>
                      navigation.navigate('WalletDetails', {
                        walletID: wallet.getID(),
                      }),
                    true,
                  )}
                </QProofGlassPanel>
              )}
              {button('More settings', () => navigation.navigate('Settings'), true)}
              <Text style={[s.footnote, muted]}>Regtest is an isolated Bitcoin network. Its coins have no monetary value.</Text>
            </>
          )}
        </Animated.View>
      </ScrollView>
      {['backup', 'review', 'add', 'send'].includes(page) && (
        <View style={[s.fixedActions, { backgroundColor: p.bg, borderTopColor: p.line, paddingBottom: insets.bottom + 10 }]}>
          {page === 'add' && button('Create', create, false, !name.trim(), 'QProofCreateWallet')}
          {page === 'send' && button('Review payment', review, false, !receiver || !receiverClient?.registered || !client?.connected)}
          {page === 'backup' &&
            button(
              'I wrote them down',
              () => {
                setVerifyIndex(0);
                go('verify');
              },
              false,
              !backupVisible,
            )}
          {page === 'review' && (
            <>
              {button('Confirm and send', confirm, false, false, 'QProofConfirmSend')}
              {button('Edit payment', back, true)}
            </>
          )}
        </View>
      )}
    </KeyboardAvoidingView>
  );
};

const s = StyleSheet.create({
  root: { flex: 1 },
  cardBacklight: { position: 'absolute', left: -60, right: -60, top: -30, bottom: -36 },
  carouselLight: { position: 'absolute', left: 20, top: 30, width: CARD_WIDTH, height: CARD_HEIGHT },
  totalHero: { alignItems: 'center', paddingTop: 6, paddingBottom: 18, gap: 9 },
  totalLabel: { fontSize: 14, fontWeight: '500' },
  totalBalance: { fontSize: 42, fontWeight: '500', letterSpacing: -1.8, fontVariant: ['tabular-nums'] },
  totalUnit: { fontSize: 13, fontWeight: '500' },
  totalMeta: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  metaSeparator: { width: 1, height: 12 },
  activityPanel: { borderRadius: RAD, paddingHorizontal: 18, paddingTop: 20, paddingBottom: 8, marginTop: 8 },
  activityHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 9 },
  transactionIcon: { width: 38, height: 38, borderRadius: 19, backgroundColor: '#1c211d', alignItems: 'center', justifyContent: 'center' },
  walletActions: { flexDirection: 'row', justifyContent: 'center', gap: 46, paddingTop: 18, paddingBottom: 14 },
  walletAction: { width: 76, height: 84 },
  actionCircle: {
    width: 58,
    height: 58,
    borderRadius: 29,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionLabel: { fontSize: 14, fontWeight: '500', marginTop: 10 },
  flex: { flex: 1 },
  press: { justifyContent: 'center', alignItems: 'center' },
  top: { paddingHorizontal: 20, paddingBottom: 12 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 44,
  },
  headerTitle: { fontSize: 22, fontWeight: '500', letterSpacing: -0.6 },
  iconButton: { width: 44, height: 44, borderRadius: 22 },
  backSurface: { backgroundColor: '#19221b' },
  content: { paddingHorizontal: 20, paddingTop: 8 },
  pageContent: { paddingHorizontal: 24 },
  intro: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 20,
  },
  eyebrow: { fontSize: 11, letterSpacing: 1.8, fontWeight: '600' },
  pill: {
    flexDirection: 'row',
    gap: 6,
    alignItems: 'center',
    alignSelf: 'flex-start',
    borderRadius: 99,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  pillText: { fontSize: 12, fontWeight: '600' },
  dot: { width: 5, height: 5, borderRadius: 3 },
  selectedDot: { width: 6, height: 6, borderRadius: 3 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  carousel: { marginHorizontal: -20 },
  carouselContent: { paddingHorizontal: 20, gap: 20, paddingTop: 30, paddingBottom: 36 },
  walletCardGlow: { width: CARD_WIDTH, height: CARD_HEIGHT, borderRadius: RAD },
  walletCard: { width: CARD_WIDTH, height: CARD_HEIGHT, borderRadius: RAD, overflow: 'hidden' },
  walletCardInner: { padding: 22, width: '100%', height: '100%', justifyContent: 'space-between' },
  walletLabel: { fontSize: 14, fontWeight: '500', flex: 1 },
  balanceRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 7,
  },
  balance: { fontSize: 30, fontWeight: '500', letterSpacing: -1, flexShrink: 1 },
  balanceUnit: { fontSize: 14, fontWeight: '500', letterSpacing: 0 },
  cardBrand: { flexDirection: 'row', gap: 5, alignItems: 'center' },
  cardBottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  addCard: { width: 130, height: CARD_HEIGHT, borderWidth: StyleSheet.hairlineWidth, borderRadius: RAD },

  button: {
    minHeight: 54,
    borderRadius: 99,
    borderWidth: 0,
    marginBottom: 12,
    flexGrow: 1,
  },
  buttonText: {
    fontSize: 15,
    fontWeight: '600',
    paddingHorizontal: 20,
    paddingVertical: 14,
  },
  sectionHeading: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 15,
    marginBottom: 12,
  },
  sectionTitle: { fontSize: 19, fontWeight: '500', letterSpacing: -0.5 },
  transaction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: 18,
  },
  compactTransaction: { paddingVertical: 14 },
  lastTransaction: { borderBottomWidth: 0 },
  transactionTitle: { fontSize: 14, fontWeight: '500', marginBottom: 4 },
  transactionAmount: { alignItems: 'flex-end', gap: 4 },
  transactionValue: {
    fontSize: 14,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  small: { fontSize: 13, lineHeight: 19 },
  tiny: { fontSize: 10, lineHeight: 14 },
  cardTitle: { fontSize: 15, fontWeight: '600', lineHeight: 22 },
  body: { fontSize: 15, lineHeight: 23, marginBottom: 12 },
  empty: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: RAD,
    alignItems: 'center',
    padding: 26,
    gap: 12,
    marginTop: 10,
  },
  infoCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: RAD,
    padding: 20,
    gap: 12,
    marginTop: 22,
  },
  balanceGlow: { position: 'relative', marginTop: 8, marginBottom: 8 },
  balancePanel: { width: '100%', aspectRatio: CARD_RATIO, borderRadius: 22, overflow: 'hidden' },
  cardMuted: { color: '#d3e8d5' },
  balancePanelContent: { flex: 1, padding: 24, justifyContent: 'space-between' },
  balancePanelValue: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  bigBalance: {
    fontSize: 38,
    fontWeight: '500',
    letterSpacing: -1.5,
    flexShrink: 1,
  },
  proofCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: RAD,
    padding: 18,
    flexDirection: 'row',
    gap: 12,
    alignItems: 'center',
    marginTop: 8,
  },
  transactionProofCard: { marginBottom: 16 },
  chevron: { fontSize: 26 },
  pageTitle: {
    fontSize: 29,
    lineHeight: 35,
    fontWeight: '500',
    letterSpacing: -0.9,
    marginTop: 16,
    marginBottom: 12,
  },
  label: { fontSize: 13, fontWeight: '500', lineHeight: 18 },
  field: { marginTop: 20, marginBottom: 12, gap: 9 },
  inputShell: { borderRadius: RAD, borderWidth: StyleSheet.hairlineWidth },
  amountInput: { fontSize: 30, minHeight: 72, fontWeight: '500', letterSpacing: -0.7 },
  introMark: { paddingTop: 18, marginBottom: 8 },
  input: {
    borderWidth: 0,
    borderRadius: RAD,
    paddingHorizontal: 17,
    paddingVertical: 17,
    fontSize: 16,
    minHeight: 54,
  },
  typeCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: RAD,
    padding: 18,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    marginTop: 10,
  },
  check: { fontSize: 20, color: GREEN, fontWeight: '600' },
  spacer: { height: 24 },
  footnote: {
    fontSize: 12,
    lineHeight: 19,
    textAlign: 'center',
    marginTop: 16,
    marginBottom: 16,
    paddingHorizontal: 8,
  },
  centerHero: {
    alignItems: 'center',
    paddingTop: 18,
    paddingBottom: 24,
    gap: 6,
  },
  centerBody: {
    fontSize: 15,
    lineHeight: 23,
    textAlign: 'center',
    maxWidth: 310,
  },
  backupHero: { paddingTop: 4, paddingBottom: 10 },
  backupTitle: { fontSize: 25, marginTop: 6, marginBottom: 6 },
  wordGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginVertical: 8,
  },
  word: {
    width: '31.7%',
    minHeight: 44,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: RAD,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 8,
  },
  wordNumber: { fontSize: 11, minWidth: 14 },
  wordText: { fontSize: 14, fontWeight: '500' },
  receiveCard: { borderRadius: RAD, borderWidth: StyleSheet.hairlineWidth, padding: 18, marginBottom: 22 },
  transactionHero: { paddingTop: 8, paddingBottom: 16, gap: 4 },
  transactionHeroAmount: { marginVertical: 6 },
  metaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  transactionHeroIcon: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', marginBottom: 8 },
  qr: {
    backgroundColor: '#ffffff',
    padding: 20,
    borderRadius: RAD,
    alignSelf: 'center',
    marginVertical: 8,
  },
  address: {
    textAlign: 'center',
    fontSize: 14,
    lineHeight: 22,
    marginVertical: 14,
    paddingHorizontal: 12,
  },
  recipient: { borderWidth: StyleSheet.hairlineWidth, borderRadius: RAD, marginTop: 12 },
  recipientInner: {
    padding: 15,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 13,
    width: '100%',
  },
  copySmall: {
    color: GREEN,
    fontSize: 13,
    fontWeight: '600',
    paddingVertical: 12,
    minHeight: 44,
  },
  sendAmount: {
    fontSize: 43,
    fontWeight: '500',
    letterSpacing: -1.5,
    marginVertical: 14,
  },
  detailCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: RAD,
    paddingHorizontal: 19,
    marginTop: 12,
    marginBottom: 20,
  },
  fixedActions: { paddingTop: 12, paddingHorizontal: 24, borderTopWidth: StyleSheet.hairlineWidth },
  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  codeText: { fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', fontSize: 13, lineHeight: 20 },
  dataLabelRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  dataRow: {
    paddingVertical: 13,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 4,
  },
  rowValue: { fontSize: 15, lineHeight: 22 },
  quietNote: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    paddingVertical: 14,
    paddingHorizontal: 6,
  },
  successIcon: {
    width: 80,
    height: 80,
    borderRadius: 40,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 15,
  },
  proofRecord: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: RAD,
    padding: 17,
    gap: 10,
    marginTop: 12,
    marginBottom: 4,
  },
  explorerStats: {
    borderRadius: RAD,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 24,
    padding: 14,
    marginTop: 7,
  },
  statNumber: { fontSize: 32, fontWeight: '500', marginBottom: 5 },
  verticalLine: { width: 1, height: 38 },
  settingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 28,
    paddingTop: 18,
    paddingBottom: 6,
  },
  error: {
    borderRadius: RAD,
    borderWidth: StyleSheet.hairlineWidth,
    marginHorizontal: 20,
    padding: 15,
  },
});
export default QProofHome;
