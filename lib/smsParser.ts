import type { PaymentMethodId } from './types';

export interface ParsedMfsSms {
  method: PaymentMethodId;
  amount: number;
  trxId: string;
  senderNumber: string;
  rawMessage: string;
}

const BN_TO_EN = (s: string) =>
  s.replace(/[০-৯]/g, (d) => '০১২৩৪৫৬৭৮৯'.indexOf(d).toString());

/**
 * Parse Bangladesh MFS (bKash, Nagad, Rocket, Upay) confirmation SMS messages
 * to extract method, amount, sender mobile number, and Transaction ID (TrxID).
 */
export function parseMfsSms(rawMessage: string, rawSenderHint?: string): ParsedMfsSms | null {
  const msg = BN_TO_EN((rawMessage || '').trim());
  if (!msg) return null;

  const lower = msg.toLowerCase();
  const senderHintLower = (rawSenderHint || '').toLowerCase();

  // 1. Detect MFS method
  let method: PaymentMethodId = 'bkash';
  if (lower.includes('nagad') || senderHintLower.includes('nagad')) {
    method = 'nagad';
  } else if (lower.includes('rocket') || lower.includes('dbbl') || senderHintLower.includes('rocket')) {
    method = 'rocket';
  } else if (lower.includes('upay') || senderHintLower.includes('upay')) {
    method = 'upay';
  } else if (lower.includes('bkash') || senderHintLower.includes('bkash')) {
    method = 'bkash';
  }

  // Only process incoming money received SMS (ignore cash-out / send-money-out if clearly outgoing)
  // Typical bKash/Nagad/Rocket incoming keywords: "received", "cash in", "money received"
  const isIncoming =
    lower.includes('received') ||
    lower.includes('cash in') ||
    lower.includes('credited') ||
    lower.includes('trxid') ||
    lower.includes('txnid');
  if (!isIncoming) return null;

  // 2. Extract TrxID / TxnID
  const trxMatch = msg.match(/(?:TrxID|TxnID|TxnId|Transaction\s*ID)\s*[:#-]?\s*([A-Z0-9_-]{4,64})/i);
  const trxId = trxMatch ? trxMatch[1].toUpperCase() : '';
  if (!trxId) return null;

  // 3. Extract Amount (e.g. "Tk 1,500.00", "Tk1500", "Amount: Tk 1,500.00", "BDT 1500")
  const amountMatch =
    msg.match(/(?:received|amount)\s*[:#-]?\s*(?:Tk\.?|BDT|৳)?\s*([0-9,]+(?:\.[0-9]+)?)/i) ||
    msg.match(/(?:Tk\.?|BDT|৳)\s*([0-9,]+(?:\.[0-9]+)?)/i);
  const amount = amountMatch ? parseFloat(amountMatch[1].replace(/,/g, '')) : 0;
  if (!amount || isNaN(amount) || amount <= 0) return null;

  // 4. Extract Sender Mobile Number
  const phoneMatch = msg.match(/(?:from|sender)\s*[:#-]?\s*(\+?8801[0-9]{9}|01[0-9]{9,10})/i) ||
    msg.match(/(01[3-9][0-9]{8})/);
  const senderNumber = phoneMatch ? phoneMatch[1] : '';

  return {
    method,
    amount,
    trxId,
    senderNumber,
    rawMessage: msg.slice(0, 500),
  };
}
