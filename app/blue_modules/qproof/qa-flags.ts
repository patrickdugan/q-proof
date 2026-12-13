/**
 * QA build switches. Both must be false/empty in any build given to testers or users; a unit test checks it.
 * QA_SAMPLE_TRANSACTIONS shows the sample rows from demo-transactions.ts on Android (iOS uses a user default).
 * QA_CLOUD_URL points the registry at a local qproof-cloud dev server (Android emulator: http://10.0.2.2:8787).
 */
export const QA_SAMPLE_TRANSACTIONS = false;
export const QA_CLOUD_URL = '';
