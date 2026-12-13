import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { Transaction } from 'bitcoinjs-lib';

import Confirm from '../../screen/send/Confirm';
import PsbtWithHardwareWallet from '../../screen/send/psbtWithHardwareWallet';
import { approveSend, unsettledInputs } from '../../blue_modules/qproof/custody-store';
import { ensureConnected } from '../../blue_modules/BlueElectrum';
import { assertMainnetSendingUnlocked } from '../../blue_modules/qproof/mainnet-lock';
import { unlockWithBiometrics } from '../../hooks/useBiometrics';
import presentAlert from '../../components/Alert';
import { confirmUnsettledSpend } from '../../components/confirmUnsettledSpend';
import loc from '../../loc';

// Both screens that send warn before spending a Q-Proof coin whose timestamp is not settled yet, and send nothing
// until the user chooses to spend anyway.
const mockBroadcast = jest.fn(async (_hex: string) => true);
const mockNavigate = jest.fn();
let mockParams: any = {};

jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useNavigation: () => ({
    setParams: jest.fn(),
    setOptions: jest.fn(),
    navigate: mockNavigate,
    goBack: jest.fn(),
    dispatch: jest.fn(),
  }),
  useRoute: () => ({ params: mockParams }),
  useIsFocused: () => true,
}));
jest.mock('../../hooks/context/useStorage', () => {
  const wallets = [
    {
      getID: () => 'wallet-1',
      broadcastTx: (hex: string) => mockBroadcast(hex),
    },
  ];
  return {
    useStorage: () => ({
      wallets,
      txMetadata: {},
      counterpartyMetadata: {},
      fetchAndSaveWalletTransactions: jest.fn(async () => {}),
    }),
  };
});
jest.mock('../../hooks/context/useSettings', () => ({
  useSettings: () => ({ isElectrumDisabled: false }),
}));
jest.mock('../../hooks/useBiometrics', () => ({
  useBiometrics: () => ({ isBiometricUseCapableAndEnabled: async () => true }),
  unlockWithBiometrics: jest.fn(async () => true),
}));
jest.mock('../../components/themes', () => {
  const actual = jest.requireActual('../../components/themes');
  return { ...actual, useTheme: () => actual.BlueDefaultTheme };
});
jest.mock('react-native/Libraries/Components/Switch/Switch', () => ({
  __esModule: true,
  default: 'Switch',
}));
const mockPayjoin = jest.fn(async () => {});
jest.mock('payjoin-client', () => ({
  PayjoinClient: jest.fn(() => ({ run: () => mockPayjoin() })),
}));
jest.mock('../../class/payjoin-transaction', () => ({
  __esModule: true,
  default: jest.fn(() => ({ getPayjoinPsbt: () => undefined })),
}));
jest.mock('../../components/Alert', () => ({
  __esModule: true,
  default: jest.fn(),
}));
jest.mock('../../components/QProofBackdrop', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('../../screen/wallets/QProofMainPage', () => ({
  QProofCardMaterial: () => null,
}));
jest.mock('../../components/DynamicQRCode', () => ({
  DynamicQRCode: () => null,
}));
jest.mock('../../components/SafeArea', () => {
  const { View } = require('react-native');
  return {
    __esModule: true,
    default: ({ children }: any) => <View>{children}</View>,
  };
});
jest.mock('../../blue_modules/BlueElectrum', () => ({
  ensureConnected: jest.fn(async () => true),
}));
jest.mock('../../blue_modules/notifications', () => ({
  majorTomToGroundControl: jest.fn(),
}));
jest.mock('../../blue_modules/hapticFeedback', () => ({
  __esModule: true,
  default: jest.fn(),
  HapticFeedbackTypes: {},
}));
jest.mock('../../blue_modules/qproof/mainnet-build', () => ({
  usesNativeMainnetWallet: true,
}));
jest.mock('../../blue_modules/qproof/mainnet-lock', () => ({
  assertMainnetSendingUnlocked: jest.fn(async () => {}),
}));
jest.mock('../../blue_modules/qproof/custody-store', () => ({
  unsettledInputs: jest.fn(),
  approveSend: jest.fn(async () => {}),
  issueCustody: jest.fn(async () => null),
}));

const tx = new Transaction();
tx.addInput(new Uint8Array(32).fill(1), 0);
tx.addOutput(new Uint8Array([0x51]), 1_000n);
const hex = tx.toHex();

const screens: [string, () => React.ReactElement, any][] = [
  [
    'Confirm',
    () => <Confirm />,
    {
      walletID: 'wallet-1',
      tx: hex,
      fee: 0.00001,
      satoshiPerByte: 1,
      recipients: [{ address: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', value: 1_000 }],
    },
  ],
  ['hardware wallet', () => <PsbtWithHardwareWallet />, { walletID: 'wallet-1', txhex: hex }],
];

const warning = () => jest.mocked(presentAlert).mock.calls.at(-1)![0] as any;

beforeEach(() => {
  jest.clearAllMocks();
  mockBroadcast.mockResolvedValue(true);
  jest.mocked(unlockWithBiometrics).mockResolvedValue(true);
  jest.mocked(ensureConnected).mockResolvedValue(true);
  jest.mocked(assertMainnetSendingUnlocked).mockResolvedValue(undefined);
  jest.mocked(approveSend).mockResolvedValue(undefined);
});

describe.each(screens)('%s screen', (_name, screen, params) => {
  const pressSend = async () => {
    mockParams = params;
    const view = render(screen());
    await act(async () => {
      fireEvent.press(view.getByText(loc.send.confirm_sendNow));
    });
    return view;
  };

  it('warns, and sends nothing when the user cancels', async () => {
    jest.mocked(unsettledInputs).mockResolvedValue(1);
    const view = await pressSend();
    await waitFor(() => expect(presentAlert).toHaveBeenCalledTimes(1));
    expect(unsettledInputs).toHaveBeenCalledWith('wallet-1', hex);
    expect(warning()).toMatchObject({
      title: loc.qproof_mainnet.unsettled_title,
      message: loc.qproof_mainnet.unsettled_one,
    });
    expect(warning().buttons.map((b: any) => b.text)).toEqual([loc._.cancel, loc.qproof_mainnet.unsettled_spend]);
    expect(mockBroadcast).not.toHaveBeenCalled();
    await act(async () => warning().buttons[0].onPress());
    expect(mockBroadcast).not.toHaveBeenCalled();
    expect(approveSend).not.toHaveBeenCalled();
    view.getByText(loc.send.confirm_sendNow); // the button is back, so the user can try again later
    view.unmount();
  });

  it('sends once the user chooses to spend anyway', async () => {
    jest.mocked(unsettledInputs).mockResolvedValue(2);
    const view = await pressSend();
    await waitFor(() => expect(presentAlert).toHaveBeenCalledTimes(1));
    expect(warning().message).toBe(loc.qproof_mainnet.unsettled_many);
    await act(async () => warning().buttons[1].onPress());
    await waitFor(() => expect(mockBroadcast).toHaveBeenCalledWith(hex));
    expect(unlockWithBiometrics).toHaveBeenCalled(); // the warning never replaces the unlock
    view.unmount();
  });

  it('sends without a warning when nothing is unsettled', async () => {
    jest.mocked(unsettledInputs).mockResolvedValue(0);
    const view = await pressSend();
    await waitFor(() => expect(mockBroadcast).toHaveBeenCalledWith(hex));
    expect(presentAlert).not.toHaveBeenCalled();
    view.unmount();
  });
});

it.each([
  ['cancel', 0, 0],
  ['spend anyway', 1, 1],
])('a payjoin is warned about before anything reaches its server: %s', async (_choice, button, runs) => {
  mockPayjoin.mockResolvedValue(undefined);
  const { PayjoinClient } = require('payjoin-client');
  PayjoinClient.mockImplementation(() => ({ run: () => mockPayjoin() }));
  require('../../class/payjoin-transaction').default.mockImplementation(() => ({ getPayjoinPsbt: () => undefined }));
  jest.mocked(unsettledInputs).mockResolvedValue(1);
  mockParams = {
    ...screens[0][2],
    payjoinUrl: 'https://payjoin.test',
    targets: screens[0][2].recipients,
  };
  const view = render(<Confirm />);
  fireEvent(view.getByTestId('PayjoinSwitch'), 'valueChange', true);
  await act(async () => {
    fireEvent.press(view.getByText(loc.send.confirm_sendNow));
  });
  await waitFor(() => expect(presentAlert).toHaveBeenCalledTimes(1));
  expect(mockPayjoin).not.toHaveBeenCalled();
  await act(async () => warning().buttons[button].onPress());
  expect(mockPayjoin).toHaveBeenCalledTimes(runs);
  view.unmount();
});

it('warns, and does not block the send, when the check itself fails', async () => {
  jest.mocked(unsettledInputs).mockRejectedValue(new Error('Keychain is busy'));
  const answer = confirmUnsettledSpend('wallet-1', hex);
  await waitFor(() => expect(presentAlert).toHaveBeenCalledTimes(1));
  warning().buttons[1].onPress();
  await expect(answer).resolves.toBe(true);
});
