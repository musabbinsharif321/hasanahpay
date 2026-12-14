import { NextRequest, NextResponse } from 'next/server';
import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { parseMfsSms } from '@/lib/smsParser';

const DEFAULT_WEBHOOK_SECRET = process.env.SMS_WEBHOOK_SECRET || 'hts_sms_verify_2026';

async function handleIncomingSms(req: NextRequest) {
  try {
    const url = new URL(req.url);
    let body: Record<string, unknown> = {};

    if (req.method === 'POST') {
      const contentType = req.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        body = await req.json().catch(() => ({}));
      } else if (contentType.includes('application/x-www-form-urlencoded')) {
        const form = await req.formData().catch(() => null);
        if (form) {
          form.forEach((v, k) => {
            body[k] = String(v);
          });
        }
      }
    }

    const secret =
      req.headers.get('x-webhook-secret') ||
      url.searchParams.get('secret') ||
      (typeof body.secret === 'string' ? body.secret : '');

    if (secret !== DEFAULT_WEBHOOK_SECRET) {
      return NextResponse.json({ error: 'Unauthorized webhook secret' }, { status: 401 });
    }

    const rawMessage = String(
      body.message ||
        body.text ||
        body.body ||
        body.sms ||
        url.searchParams.get('message') ||
        url.searchParams.get('text') ||
        ''
    );

    const rawSender = String(
      body.sender ||
        body.from ||
        url.searchParams.get('sender') ||
        url.searchParams.get('from') ||
        ''
    );

    const parsed = parseMfsSms(rawMessage, rawSender);
    if (!parsed) {
      return NextResponse.json(
        { ignored: true, reason: 'No valid MFS TrxID/Amount found in SMS' },
        { status: 200 }
      );
    }

    await setDoc(doc(db, 'smsInbox', parsed.trxId), {
      trxId: parsed.trxId,
      amount: parsed.amount,
      method: parsed.method,
      senderNumber: parsed.senderNumber,
      rawMessage: parsed.rawMessage,
      secret: DEFAULT_WEBHOOK_SECRET,
      receivedAt: serverTimestamp(),
    });

    return NextResponse.json({
      success: true,
      trxId: parsed.trxId,
      amount: parsed.amount,
      method: parsed.method,
    });
  } catch (err) {
    console.error('SMS Verify Webhook Error:', err);
    return NextResponse.json({ error: 'Failed to process SMS' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  return handleIncomingSms(req);
}

export async function GET(req: NextRequest) {
  return handleIncomingSms(req);
}
