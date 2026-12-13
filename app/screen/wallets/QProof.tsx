import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, Modal, Pressable, Share, StyleSheet, Text, TextInput, View } from 'react-native';
import { RouteProp, useRoute, useNavigation } from '@react-navigation/native';
import { HDSegwitBech32Wallet } from '../../class/wallets/hd-segwit-bech32-wallet';
import { showFilePickerAndReadFile } from '../../blue_modules/fs';
import { demoAddresses } from '../../blue_modules/qproof/bitcoin';
import { inspectPairing, QProofClient } from '../../blue_modules/qproof/client';
import { Document } from '../../blue_modules/qproof/crypto';
import { openQProof } from '../../blue_modules/qproof/storage';
import Button from '../../components/Button';
import RNFS from 'react-native-fs';
import Icon from '../../components/Icon';
import SafeAreaScrollView from '../../components/SafeAreaScrollView';
import { SettingsFootnote, SettingsListItem, SettingsSection } from '../../components/SettingsSection';
import { useTheme } from '../../components/themes';
import { useStorage } from '../../hooks/context/useStorage';
import { unlockWithBiometrics, useBiometrics } from '../../hooks/useBiometrics';
import loc from '../../loc';
import { DetailViewStackParamList } from '../../navigation/DetailViewStackParamList';

type Tab = 'wallet' | 'explorer' | 'proofs';
const btc = (sats: number) => (sats / 1e8).toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
const short = (s: string) => (s.length > 24 ? s.slice(0, 12) + '…' + s.slice(-8) : s);

const QProof: React.FC = () => {
  const { walletID } = useRoute<RouteProp<DetailViewStackParamList, 'QProof'>>().params;
  const { wallets } = useStorage();
  const navigation = useNavigation();
  const wallet = wallets.find(w => w.getID() === walletID);
  const { colors } = useTheme();
  const { isBiometricUseCapableAndEnabled } = useBiometrics();
  const client = useRef<QProofClient | null>(null);
  const mounted = useRef(true);
  const locked = useRef(false);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [pairing, setPairing] = useState('');
  const [editingConnection, setEditingConnection] = useState(false);
  const [tab, setTab] = useState<Tab>('wallet');
  const [detail, setDetail] = useState<Document | null>(null);
  const [, render] = useState(0);
  const theme = StyleSheet.create({
    text: { color: colors.foregroundColor },
    muted: { color: colors.alternativeTextColor },
    accent: { color: colors.successCheck },
    input: {
      color: colors.foregroundColor,
      backgroundColor: colors.inputBackgroundColor,
      borderColor: colors.inputBorderColor,
    },
    selected: { backgroundColor: colors.cardSectionBackground },
    sheet: { backgroundColor: colors.background },
    notice: { backgroundColor: colors.cardSectionBackground },
  });
  const run = useCallback(
    async (label: string, action: () => Promise<unknown>, signing = false) => {
      if (locked.current) return;
      locked.current = true;
      setBusy(label);
      setError('');
      try {
        if (signing && (await isBiometricUseCapableAndEnabled()) && !(await unlockWithBiometrics())) return;
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        await action();
      } catch (e) {
        if (mounted.current) setError(e instanceof Error ? e.message : loc.qproof.request_failed);
      } finally {
        locked.current = false;
        if (mounted.current) {
          setBusy('');
          render(n => n + 1);
        }
      }
    },
    [isBiometricUseCapableAndEnabled],
  );

  useEffect(() => {
    mounted.current = true;
    run(loc.qproof.loading, async () => {
      client.current = await openQProof(walletID);
      if (client.current) await client.current.refresh();
    }).finally(() => {
      if (mounted.current) {
        setReady(true);
        if (client.current && !client.current.connected) setTab('proofs');
      }
    });
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') setPairing('');
    });
    return () => {
      mounted.current = false;
      subscription.remove();
      client.current?.dispose();
      client.current = null;
    };
    // Each route owns one client for the selected native wallet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [walletID]);

  if (!(wallet instanceof HDSegwitBech32Wallet)) return <Text style={[styles.body, theme.text]}>{loc.qproof.wallet_required}</Text>;
  const c = client.current;
  const addresses = demoAddresses(wallet);
  const payment = c?.state.payment;
  const pendingBalance =
    c?.state.funded
      .filter(coin => !c.outputs.some(o => o.id === `${coin.txid}:${coin.vout}`))
      .reduce((sum, coin) => sum + coin.value_sats, 0) || 0;
  const balance = c?.outputs.filter(o => o.state === 'unspent').reduce((n, o) => n + o.value_sats, 0) || 0;
  const hasUnproven = c?.state.funded.some(coin => !c.outputs.some(o => o.id === `${coin.txid}:${coin.vout}`));
  const pair = () =>
    run(loc.qproof.connecting, async () => {
      let document;
      try {
        document = JSON.parse(pairing);
      } catch {
        throw new Error(loc.qproof.invalid_pairing);
      }
      const connection = await inspectPairing(document);
      await new Promise<void>(resolve =>
        Alert.alert(loc.qproof.verify_server, connection.url + '\n\n' + connection.trust.service_id, [
          { text: loc._.cancel, style: 'cancel', onPress: () => resolve() },
          {
            text: loc.qproof.connect,
            onPress: async () => {
              try {
                const next = await openQProof(walletID, connection);
                client.current?.dispose();
                client.current = next;
                setPairing('');
                setEditingConnection(false);
                await next?.refresh();
              } catch (e) {
                setError(e instanceof Error ? e.message : loc.qproof.request_failed);
              }
              resolve();
            },
          },
        ]),
      );
    });
  const exportProofs = () =>
    run(loc.qproof.exporting, () =>
      Share.share({
        title: loc.qproof.proofs,
        message: JSON.stringify(
          {
            format: 'qproof-bluewallet-proof-bundle-v1',
            network: 'regtest',
            trust: c?.connection.trust,
            receipts: c?.state.receipts,
          },
          null,
          2,
        ),
      }),
    );
  const action = (title: string, progress: string, fn: () => Promise<unknown>, id: string, disabled = false) => (
    <Button title={title} disabled={!!busy || disabled} onPress={() => run(progress, fn, true)} testID={id} />
  );
  const receiptTitle = (r: Document) =>
    ({
      wallets: loc.qproof.identity,
      claims: loc.qproof.ownership,
      'bitcoin/broadcast': loc.qproof.sent_payment,
      transfers: loc.qproof.continued_proof,
    })[r.event.kind as string] || r.event.kind;

  return (
    <SafeAreaScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" testID="QProofScreen">
      <View style={styles.hero}>
        <View style={styles.brand}>
          <Icon name="shield-checkmark-outline" type="ionicons" size={32} color={colors.successCheck} />
          <Text style={[styles.title, theme.text]}>{loc.qproof.title}</Text>
        </View>
        <Text style={[styles.subtitle, theme.muted]}>{loc.qproof.tagline}</Text>
        <Text style={[styles.network, theme.accent]}>{loc.qproof.test_network}</Text>
        <Pressable onPress={() => navigation.navigate('QProofGuide')} accessibilityRole="button" testID="QProofGuideLink">
          <Text style={[styles.guideLink, theme.accent]}>{loc.qproof.guide_title}</Text>
        </Pressable>
      </View>
      {!!busy && (
        <View style={styles.progress} accessibilityLiveRegion="polite">
          <ActivityIndicator color={colors.successCheck} />
          <Text style={[styles.body, theme.muted]}>{busy}</Text>
        </View>
      )}
      {!!error && (
        <View style={[styles.notice, theme.notice]} accessibilityRole="alert">
          <Text style={[styles.body, theme.text]}>{error}</Text>
        </View>
      )}
      {!c || editingConnection ? (
        <SettingsSection containerStyle={styles.card} title={loc.qproof.connect_title}>
          <View style={styles.section}>
            <SettingsFootnote>{loc.qproof.connect_help}</SettingsFootnote>
            <TextInput
              style={[styles.input, theme.input]}
              value={pairing}
              onChangeText={setPairing}
              multiline
              autoCapitalize="none"
              autoCorrect={false}
              placeholder={loc.qproof.pairing_placeholder}
              placeholderTextColor={colors.alternativeTextColor}
              accessibilityLabel={loc.qproof.pairing_placeholder}
              testID="QProofPairingInput"
              textContentType="none"
            />
            <SettingsListItem
              title={loc.qproof.import_pairing}
              iconName="document"
              disabled={!!busy}
              onPress={() =>
                run(loc.qproof.loading, async () => {
                  const file = await showFilePickerAndReadFile();
                  if (file.data) {
                    const path = String(file.uri).replace(/^file:\/\//, '');
                    if (path.startsWith(RNFS.CachesDirectoryPath + '/')) await RNFS.unlink(path);
                    setPairing(file.data);
                  }
                })
              }
              testID="QProofImportPairing"
            />
            <Button title={loc.qproof.connect} onPress={pair} disabled={!ready || !!busy || !pairing.trim()} testID="QProofConnect" />
            {!!c && <Button title={loc.qproof.close} onPress={() => setEditingConnection(false)} disabled={!!busy} />}
          </View>
        </SettingsSection>
      ) : (
        <>
          <View style={styles.tabs} accessibilityRole="tablist">
            {(['wallet', 'explorer', 'proofs'] as Tab[]).map(t => (
              <Pressable
                key={t}
                onPress={() => setTab(t)}
                style={[styles.tab, tab === t && theme.selected]}
                accessibilityRole="tab"
                accessibilityState={{ selected: tab === t }}
                testID={'QProofTab-' + t}
              >
                <Text style={[styles.tabText, tab === t ? theme.text : theme.muted]}>{loc.qproof[t]}</Text>
              </Pressable>
            ))}
          </View>
          {tab === 'wallet' && !c.connected && !busy && (
            <SettingsSection containerStyle={styles.card} title={loc.qproof.offline_title}>
              <View style={styles.section}>
                <Text style={[styles.body, theme.muted]}>{loc.qproof.offline_help}</Text>
                <Button title={loc.qproof.refresh} onPress={() => run(loc.qproof.refreshing, () => c.refresh())} testID="QProofRefresh" />
              </View>
            </SettingsSection>
          )}
          {tab === 'wallet' && c.connected && (
            <>
              <SettingsSection containerStyle={styles.card}>
                <View style={styles.section}>
                  <Text style={[styles.label, theme.muted]}>{loc.qproof.test_balance}</Text>
                  <Text style={[styles.balance, theme.text]}>
                    {btc(balance)} <Text style={styles.unit}>tBTC</Text>
                  </Text>
                  {pendingBalance > 0 && (
                    <Text style={[styles.body, theme.accent]}>
                      {btc(pendingBalance)} tBTC · {loc.qproof.pending_ownership}
                    </Text>
                  )}
                  <SettingsFootnote>{loc.qproof.signing_help}</SettingsFootnote>
                </View>
              </SettingsSection>
              <SettingsSection
                containerStyle={styles.card}
                title={payment?.stage === 'complete' ? loc.qproof.payment_complete : loc.qproof.next_step}
              >
                <View style={styles.section}>
                  {!c.registered ? (
                    <>
                      <Text style={[styles.body, theme.muted]}>{loc.qproof.identity_help}</Text>
                      {action(loc.qproof.create_identity, loc.qproof.registering, () => c.register(), 'QProofRegister')}
                    </>
                  ) : !c.state.funded.length && !c.outputs.length ? (
                    <>
                      <Text style={[styles.body, theme.muted]}>{loc.qproof.fund_help}</Text>
                      {action(loc.qproof.receive_test, loc.qproof.funding, () => c.fund(wallet), 'QProofFund')}
                    </>
                  ) : hasUnproven ? (
                    <>
                      <Text style={[styles.body, theme.muted]}>{loc.qproof.prove_help}</Text>
                      {action(loc.qproof.prove, loc.qproof.proving, () => c.prove(wallet), 'QProofProve')}
                    </>
                  ) : payment?.stage === 'prepared' ? (
                    <>
                      <Text style={[styles.amount, theme.text]}>{btc(payment.amount_sats)} tBTC</Text>
                      <Text style={[styles.body, theme.muted]}>{loc.qproof.recipient}</Text>
                      <Text selectable style={[styles.hash, theme.text]}>
                        {payment.recipient}
                      </Text>
                      <Text style={[styles.body, theme.muted]}>
                        {loc.qproof.network_fee}: {payment.fee_sats} sats
                      </Text>
                      {action(loc.qproof.send_test, loc.qproof.broadcasting, () => c.broadcast(), 'QProofBroadcast')}
                      <Pressable
                        disabled={!!busy}
                        onPress={() => run(loc.qproof.loading, () => c.cancelPayment())}
                        accessibilityRole="button"
                      >
                        <Text style={[styles.cancel, theme.accent]}>{loc._.cancel}</Text>
                      </Pressable>
                    </>
                  ) : payment?.stage === 'broadcast' ? (
                    <>
                      <Text style={[styles.body, theme.muted]}>{loc.qproof.confirm_help}</Text>
                      <Text selectable style={[styles.hash, theme.text]}>
                        {payment.txid}
                      </Text>
                      {action(loc.qproof.confirm, loc.qproof.confirming, () => c.confirm(wallet), 'QProofConfirm')}
                    </>
                  ) : (
                    <>
                      <Text style={[styles.body, theme.muted]}>
                        {payment?.stage === 'complete' ? loc.qproof.complete_help : loc.qproof.send_help}
                      </Text>
                      {action(loc.qproof.review_test, loc.qproof.preparing, () => c.prepare(wallet), 'QProofPrepare', balance < 1001000)}
                    </>
                  )}
                </View>
              </SettingsSection>
              <SettingsSection containerStyle={styles.card}>
                <SettingsListItem
                  title={wallet.getLabel()}
                  subtitle={short(addresses.address)}
                  iconName="key"
                  onPress={() =>
                    setDetail({
                      address: addresses.address,
                      identity: c.identity.wallet_id,
                      service: c.connection.trust.service_id,
                    })
                  }
                  chevron
                />
                <SettingsListItem
                  title={loc.qproof.refresh}
                  iconName="network"
                  onPress={() => run(loc.qproof.refreshing, () => c.refresh())}
                  disabled={!!busy}
                  testID="QProofRefresh"
                />
                <SettingsListItem
                  title={loc.qproof.connection_settings}
                  iconName="settings"
                  onPress={() => setEditingConnection(true)}
                  disabled={!!busy}
                  chevron
                  testID="QProofConnectionSettings"
                />
              </SettingsSection>
            </>
          )}
          {tab === 'explorer' && (
            <SettingsSection containerStyle={styles.card} title={loc.qproof.actual_transactions}>
              {!c.transactions.length && (
                <Text style={[styles.body, styles.section, theme.muted]}>
                  {c.connected ? loc.qproof.no_transactions : loc.qproof.offline_help}
                </Text>
              )}
              {c.transactions.map(tx => (
                <SettingsListItem
                  key={tx.txid}
                  title={tx.coinbase ? loc.qproof.mined_block : loc.qproof.bitcoin_transaction}
                  subtitle={short(tx.txid)}
                  rightTitle={
                    String(tx.confirmations) + ' ' + (tx.confirmations === 1 ? loc.qproof.confirmation : loc.qproof.confirmations)
                  }
                  rightTitleStyle={[styles.confirmations, theme.muted]}
                  iconName={tx.coinbase ? 'block' : 'paperPlane'}
                  onPress={() => setDetail(tx)}
                  chevron
                  testID={'QProofTx-' + tx.txid}
                />
              ))}
            </SettingsSection>
          )}
          {tab === 'proofs' && (
            <>
              <SettingsSection containerStyle={styles.card} title={loc.qproof.verified_receipts}>
                {!c.state.receipts.length && <Text style={[styles.body, styles.section, theme.muted]}>{loc.qproof.no_receipts}</Text>}
                {[...c.state.receipts].reverse().map(r => (
                  <SettingsListItem
                    key={r.event.sequence}
                    title={receiptTitle(r)}
                    subtitle={loc.qproof.block + ' ' + r.block.header.height}
                    iconName="verified"
                    onPress={() => setDetail(r)}
                    chevron
                    testID={'QProofReceipt-' + r.event.sequence}
                  />
                ))}
                {!!c.state.receipts.length && (
                  <SettingsListItem
                    title={loc.qproof.export}
                    iconName="paperPlane"
                    onPress={exportProofs}
                    disabled={!!busy}
                    testID="QProofExport"
                  />
                )}
              </SettingsSection>
              <View style={styles.footer}>
                <SettingsFootnote>{loc.qproof.receipt_help}</SettingsFootnote>
              </View>
            </>
          )}
        </>
      )}
      <View style={styles.footer}>
        <SettingsFootnote>{loc.qproof.security_scope}</SettingsFootnote>
      </View>
      <Modal visible={detail !== null} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setDetail(null)}>
        <SafeAreaScrollView style={theme.sheet} contentContainerStyle={styles.detail}>
          <Button title={loc.qproof.close} onPress={() => setDetail(null)} testID="QProofCloseDetail" />
          <Text style={[styles.detailTitle, theme.text]}>
            {detail?.format ? loc.qproof.verified_receipt : detail?.txid ? loc.qproof.bitcoin_transaction : loc.qproof.identity}
          </Text>
          {detail?.txid ? (
            <>
              <Text selectable style={[styles.hash, theme.text]}>
                {detail.txid}
              </Text>
              <Text style={[styles.body, theme.muted]}>
                {detail.confirmations} {detail.confirmations === 1 ? loc.qproof.confirmation : loc.qproof.confirmations}
              </Text>
              {detail.outputs?.map((o: Document) => (
                <View key={o.vout} style={styles.output}>
                  <Text style={[styles.amount, theme.text]}>{btc(o.value_sats)} tBTC</Text>
                  <Text selectable style={[styles.hash, theme.muted]}>
                    {o.address || o.script_pubkey}
                  </Text>
                </View>
              ))}
            </>
          ) : detail?.format ? (
            <>
              <Text style={[styles.amount, theme.text]}>{receiptTitle(detail)}</Text>
              <Text style={[styles.body, theme.muted]}>
                {loc.qproof.block} {detail.block.header.height} · ML-DSA-65
              </Text>
              <Text selectable style={[styles.hash, theme.text]}>
                {detail.block.hash}
              </Text>
              <SettingsFootnote>{loc.qproof.receipt_help}</SettingsFootnote>
            </>
          ) : (
            <Text selectable style={[styles.hash, theme.text]}>
              {JSON.stringify(detail, null, 2)}
            </Text>
          )}
        </SafeAreaScrollView>
      </Modal>
    </SafeAreaScrollView>
  );
};
const styles = StyleSheet.create({
  card: { marginBottom: 24 },
  guideLink: { fontSize: 15, fontWeight: '600', paddingVertical: 8 },
  content: { paddingTop: 16, paddingBottom: 32 },
  hero: { paddingHorizontal: 24, paddingBottom: 28, gap: 12 },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  title: { fontSize: 32, fontWeight: '700', letterSpacing: -0.8 },
  subtitle: { fontSize: 17, lineHeight: 24 },
  network: { fontSize: 13, fontWeight: '600', letterSpacing: 0.8 },
  section: { padding: 20, gap: 18 },
  input: {
    minHeight: 132,
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    fontSize: 15,
    textAlignVertical: 'top',
  },
  progress: {
    paddingHorizontal: 24,
    paddingBottom: 20,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  notice: {
    marginHorizontal: 16,
    padding: 18,
    borderRadius: 12,
    marginBottom: 24,
  },
  tabs: {
    flexDirection: 'row',
    marginHorizontal: 16,
    marginBottom: 24,
    gap: 4,
    borderRadius: 12,
    padding: 4,
  },
  tab: {
    flex: 1,
    borderRadius: 12,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabText: { fontSize: 15, fontWeight: '600' },
  confirmations: { fontSize: 12, lineHeight: 18 },
  label: { fontSize: 15 },
  balance: { fontSize: 36, fontWeight: '600', letterSpacing: -1 },
  unit: { fontSize: 18, fontWeight: '400' },
  body: { fontSize: 16, lineHeight: 24 },
  hash: { fontSize: 14, lineHeight: 21, fontFamily: 'Menlo' },
  amount: { fontSize: 24, fontWeight: '600' },
  cancel: { fontSize: 16, padding: 10, textAlign: 'center' },
  footer: { paddingHorizontal: 24, paddingBottom: 20 },
  detail: { paddingHorizontal: 24, paddingTop: 24, paddingBottom: 32, gap: 20 },
  detailTitle: { fontSize: 28, fontWeight: '600', marginTop: 12 },
  output: { paddingVertical: 16, gap: 12 },
});
export default QProof;
