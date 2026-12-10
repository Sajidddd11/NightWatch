// Shared constants from the problem statement.
export const MONEY_IN = new Set(['SALARY_CREDIT', 'REMITTANCE_IN']);
export const MONEY_OUT = new Set(['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY']);
export const MONEY_TYPES = new Set([...MONEY_IN, ...MONEY_OUT]);

export const EVENT_TYPES = new Set([
  'ANALYST_VERDICT', 'BENEFICIARY_ADD', 'BILL_PAY', 'CARD_TXN', 'DEVICE_CHANGE', 'LOGIN',
  'MFS_CASHOUT', 'PASSWORD_RESET', 'REMITTANCE_IN', 'RULES_UPDATE', 'SALARY_CREDIT',
  'SESSION_END', 'SESSION_START', 'SIM_SWAP', 'TRANSFER',
]);

export const RAILS = new Set(['NPSB', 'BEFTN', 'RTGS', 'INTERNAL']);
export const SEGMENTS = new Set(['STUDENT', 'SALARIED', 'BUSINESS', 'ELDERLY', 'EXPAT_FAMILY', 'GENERAL']);
export const AGE_BANDS = new Set(['18-25', '26-35', '36-45', '46-59', '60+']);
export const ENTRY_MODES = new Set(['ONLINE', 'POS']);
export const VERDICTS = new Set(['FRAUD', 'LEGIT']);
export const DECISIONS = new Set(['APPROVE', 'HOLD', 'DECLINE']);
export const REASONS = new Set([
  'ACCOUNT_TAKEOVER', 'MULE_ACTIVITY', 'SOCIAL_ENGINEERING_SCAM', 'CARD_TESTING',
  'DORMANT_REACTIVATION', 'NONE',
]);
