import React from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { MainnetSendingLock } from '../../components/MainnetSendingLock';
import { LOCKED_TEXT, UNLOCK_SENTENCE, isMainnetSendingUnlocked, lockMainnetSending, setOutsideAuditForTests } from '../../blue_modules/qproof/mainnet-lock';

jest.mock('../../components/themes', () => ({ useTheme: () => ({ colors: { foregroundColor: '#fff', alternativeTextColor: '#aaa', formBorder: '#333' } }) }));
jest.mock('../../components/SettingsSection', () => {
  const { Pressable, Text, View } = require('react-native');
  return {
    SettingsSection: ({ children }: any) => <View>{children}</View>,
    SettingsListItem: ({ title, onPress, testID }: any) => <Pressable testID={testID} onPress={onPress}><Text>{title}</Text></Pressable>,
  };
});

beforeEach(async () => {
  await AsyncStorage.clear();
  setOutsideAuditForTests(true);
  await lockMainnetSending();
});
afterAll(() => setOutsideAuditForTests(false));

it('shows only the locked passage, with no unlock field, before the outside audit', () => {
  setOutsideAuditForTests(false);
  const screen = render(<MainnetSendingLock />);
  expect(screen.getByText(LOCKED_TEXT)).toBeTruthy();
  expect(screen.queryByTestId('QProofMainnetUnlockInput')).toBeNull();
  setOutsideAuditForTests(true);
});

it('unlocks only after the sentence is typed key by key, and locks again', async () => {
  const screen = render(<MainnetSendingLock />);
  const input = screen.getByTestId('QProofMainnetUnlockInput');

  fireEvent.changeText(input, UNLOCK_SENTENCE); // a paste
  expect(screen.queryByTestId('QProofMainnetUnlock')).toBeNull();
  expect(input.props.value).toBe('');

  let value = '';
  for (const ch of UNLOCK_SENTENCE) { value += ch; fireEvent.changeText(input, value); }
  expect(screen.getByTestId('QProofMainnetUnlockInput').props.value).toBe(UNLOCK_SENTENCE);

  await act(async () => { fireEvent.press(screen.getByTestId('QProofMainnetUnlock')); });
  await waitFor(() => expect(screen.getByTestId('QProofMainnetLockAgain')).toBeTruthy());
  expect(await isMainnetSendingUnlocked()).toBe(true);

  await act(async () => { fireEvent.press(screen.getByTestId('QProofMainnetLockAgain')); });
  await waitFor(() => expect(screen.getByTestId('QProofMainnetUnlockInput')).toBeTruthy());
  expect(await isMainnetSendingUnlocked()).toBe(false);
  expect(screen.getByTestId('QProofMainnetUnlockInput').props.value).toBe('');
});
