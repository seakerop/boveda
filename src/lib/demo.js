// Cartera de ejemplo para probar la app sin crear una bóveda. Es ficticia, vive
// solo en memoria (no se cifra ni se guarda) y desaparece al salir.
import { todayStr } from './dates.js';

export function demoVault() {
  return {
    version: 4,
    settings: {
      baseCurrency: 'EUR',
      autoLockMin: 0,
      lockOnHide: false,
      lastBackupAt: todayStr(), // sin el aviso de backup: aquí no hay nada que guardar
      tourDone: true,
      targets: { crypto: 5, stock: 10, realestate: 80, cash: 5 },
    },
    assets: [
      { id: 'sp500', type: 'stock', name: 'iShares Core S&P 500', symbol: 'SXR8', ySymbol: 'SXR8.DE', currency: 'EUR' },
      { id: 'aapl', type: 'stock', name: 'Apple Inc.', symbol: 'AAPL', ySymbol: 'AAPL', currency: 'USD' },
      { id: 'btc', type: 'crypto', name: 'Bitcoin', symbol: 'BTC', cgId: 'bitcoin' },
      { id: 'eth', type: 'crypto', name: 'Ethereum', symbol: 'ETH', cgId: 'ethereum' },
      { id: 'sol', type: 'crypto', name: 'Solana', symbol: 'SOL', cgId: 'solana' },
      { id: 'ahorro', type: 'cash', name: 'Cuenta de ahorro', symbol: 'Cuenta de ahorro', currency: 'EUR' },
      { id: 'piso', type: 'realestate', name: 'Piso Chamberí', symbol: 'Piso Chamberí' },
    ],
    transactions: [
      { id: 't1', assetId: 'ahorro', kind: 'buy', date: '2023-01-02', qty: 9000, price: 1, fee: 0 },
      { id: 't2', assetId: 'piso', kind: 'buy', date: '2023-03-15', qty: 1, price: 215000, fee: 21000 },
      { id: 't3', assetId: 'sp500', kind: 'buy', date: '2023-04-03', qty: 12, price: 406.9, fee: 2 },
      { id: 't4', assetId: 'btc', kind: 'buy', date: '2023-06-12', qty: 0.12, price: 24000, fee: 3 },
      { id: 't5', assetId: 'sol', kind: 'buy', date: '2023-11-06', qty: 25, price: 38, fee: 1 },
      { id: 't6', assetId: 'sp500', kind: 'buy', date: '2024-01-08', qty: 10, price: 493.4, fee: 2 },
      { id: 't7', assetId: 'aapl', kind: 'buy', date: '2024-06-03', qty: 12, price: 194, fee: 1, fxRate: 0.9203 },
      { id: 't8', assetId: 'eth', kind: 'buy', date: '2024-08-19', qty: 1.5, price: 2400, fee: 3 },
      { id: 't9', assetId: 'sol', kind: 'sell', date: '2025-01-20', qty: 25, price: 235, fee: 2, cashTx: 't10', cashTo: 'ahorro' },
      { id: 't10', assetId: 'ahorro', kind: 'buy', date: '2025-01-20', qty: 5873, price: 1, fee: 0, linkedTo: 't9' },
      { id: 't11', assetId: 'aapl', kind: 'income', date: '2025-05-15', qty: 3.12, price: 1, withholding: 0.47, withholdingEs: 0, fee: 0, fxRate: 0.8915 },
      { id: 't12', assetId: 'btc', kind: 'buy', date: '2025-04-07', qty: 0.05, price: 71000, fee: 3 },
      { id: 't13', assetId: 'sp500', kind: 'buy', date: '2025-09-01', qty: 6, price: 634.5, fee: 2 },
      // Permuta: 0,5 ETH que valían 1.924 € (3 € de comisión) por 0,01957 BTC.
      { id: 't14', assetId: 'eth', kind: 'sell', date: '2025-09-15', qty: 0.5, price: 3848, fee: 3, swapTx: 't15' },
      { id: 't15', assetId: 'btc', kind: 'buy', date: '2025-09-15', qty: 0.01957, price: 1921 / 0.01957, fee: 0, swapTx: 't14' },
      // Dividendo con doble retención: 15 % en EE. UU. y 19 % del resto en España.
      { id: 't16', assetId: 'aapl', kind: 'income', date: '2025-11-13', qty: 3.12, price: 1, withholding: 0.97, withholdingEs: 0.5, fee: 0, fxRate: 0.8607 },
    ],
    valuations: [{ id: 'v1', assetId: 'piso', date: '2026-09-15', value: 268000 }],
    debts: [
      {
        id: 'hip',
        name: 'Hipoteca',
        linkedAssetId: 'piso',
        principal: 168000,
        startDate: '2024-01-01',
        termMonths: 300,
        paymentDay: 5,
        rate: { type: 'variable', index: 'euribor12m', spread: 0.65, reviewMonths: 12, nextReview: '2027-03-05', currentRate: 3.05 },
      },
    ],
    debtEvents: [],
  };
}
