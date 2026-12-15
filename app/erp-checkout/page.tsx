'use client';

import React, { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  onSnapshot,
  serverTimestamp,
  setDoc,
  updateDoc,
  Timestamp,
  writeBatch,
} from 'firebase/firestore';
import { CheckCircle2, Loader2, ShieldCheck } from 'lucide-react';
import { auth, db } from '@/lib/firebase';
import {
  DEFAULT_PAYMENT_ACCOUNTS,
  normalizePaymentAccounts,
  type BillingCycle,
  type PaymentAccountsSetting,
  type Subscription,
  type UserProfile,
} from '@/lib/types';
import { GatewayCheckoutSheet } from '@/components/GatewayCheckoutSheet';

function ErpCheckoutInner() {
  const searchParams = useSearchParams();
  const shopId = searchParams.get('shopId') || '1';
  const shopName = searchParams.get('shopName') || 'HTS GHOR';
  const clientName = searchParams.get('clientName') || 'ERP Client';
  const emailParam = (searchParams.get('email') || '').trim().toLowerCase();
  const phoneParam = (searchParams.get('phone') || '01700000000').trim();
  const cycleParam = (searchParams.get('cycle') || 'monthly') as BillingCycle;
  const amountParam = Math.max(1, Number(searchParams.get('amount') || 1500));
  const serviceNameParam =
    searchParams.get('serviceName') || `HTS GHOR ERP - ${cycleParam.toUpperCase()} Plan`;
  const currentExpiryMs = Number(searchParams.get('currentExpiryMs') || 0);

  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [subscription, setSubscription] = useState<Subscription | null>(null);
  const [paymentAccounts, setPaymentAccounts] =
    useState<PaymentAccountsSetting>(DEFAULT_PAYMENT_ACCOUNTS);
  const [sheetOpen, setSheetOpen] = useState(true);
  const [submittedDone, setSubmittedDone] = useState(false);

  useEffect(() => {
    let cancelled = false;

    async function initDirectCheckout() {
      try {
        const cleanEmail =
          emailParam && emailParam.includes('@')
            ? emailParam
            : `erp_shop_${shopId}@htsghor.app`;
        const hpPass = `HtsPayShop#${shopId}#2026`;
        const clientCode = `HP-${String(shopId).padStart(6, '0')}`;
        const cleanPhone = phoneParam.length >= 6 ? phoneParam.slice(0, 30) : '01700000000';

        let fbUser = auth.currentUser;
        if (fbUser) {
          try {
            const curSnap = await getDoc(doc(db, 'users', fbUser.uid));
            if (!curSnap.exists() || curSnap.data()?.clientCode !== clientCode) {
              await signOut(auth);
              fbUser = null;
            }
          } catch {
            await signOut(auth).catch(() => {});
            fbUser = null;
          }
        }
        if (!fbUser) {
          try {
            const cred = await signInWithEmailAndPassword(auth, cleanEmail, hpPass);
            fbUser = cred.user;
          } catch {
            try {
              const cred = await createUserWithEmailAndPassword(auth, cleanEmail, hpPass);
              fbUser = cred.user;
            } catch {
              const fallbackEmail = `erp_shop_${shopId}@htsghor.app`;
              try {
                const cred = await signInWithEmailAndPassword(auth, fallbackEmail, hpPass);
                fbUser = cred.user;
              } catch {
                const cred = await createUserWithEmailAndPassword(auth, fallbackEmail, hpPass);
                fbUser = cred.user;
              }
            }
          }
        }

        if (!fbUser || cancelled) return;

        // Ensure UserProfile exists in Hasanah Pay
        const userRef = doc(db, 'users', fbUser.uid);
        const userSnap = await getDoc(userRef);
        let profileData: UserProfile;

        if (!userSnap.exists()) {
          profileData = {
            uid: fbUser.uid,
            clientCode,
            name: clientName.slice(0, 100),
            email: fbUser.email || cleanEmail,
            phone: cleanPhone,
            companyName: shopName.slice(0, 120),
            role: 'client',
            selfRegistered: true,
            createdAt: null,
          };
          const batch = writeBatch(db);
          batch.set(userRef, {
            ...profileData,
            createdAt: serverTimestamp(),
          });
          const codeSnap = await getDoc(doc(db, 'clientIds', clientCode));
          if (!codeSnap.exists()) {
            batch.set(doc(db, 'clientIds', clientCode), {
              clientCode,
              email: fbUser.email || cleanEmail,
              uid: fbUser.uid,
              createdAt: serverTimestamp(),
            });
          }
          await batch.commit();
        } else {
          profileData = userSnap.data() as UserProfile;
        }

        // Ensure Subscription record exists/updates for this checkout
        const subId = `sub_erp_${fbUser.uid.slice(0, 12)}`;
        const subRef = doc(db, 'subscriptions', subId);
        const subSnap = await getDoc(subRef);
        const initialDue =
          currentExpiryMs > Date.now() ? new Date(currentExpiryMs) : new Date();
        const subObj: Subscription = {
          id: subId,
          clientId: fbUser.uid,
          clientName: profileData.name,
          serviceName: serviceNameParam,
          amount: amountParam,
          billingCycle: cycleParam,
          nextDueDate: subSnap.exists()
            ? (subSnap.data().nextDueDate as Timestamp)
            : Timestamp.fromDate(initialDue),
          status: 'pending_verification',
          details: `${shopName} ERP`,
        };

        if (subSnap.exists()) {
          await updateDoc(subRef, {
            serviceName: serviceNameParam,
            amount: amountParam,
            billingCycle: cycleParam,
            status: 'pending_verification',
            details: `${shopName} ERP`,
          });
        } else {
          await setDoc(subRef, subObj);
        }

        if (!cancelled) {
          setUserProfile(profileData);
          setSubscription(subObj);
          setReady(true);
        }
      } catch (err) {
        console.error(err);
        if (!cancelled) {
          setError('Could not initialize Hasanah Pay Gateway.');
        }
      }
    }

    initDirectCheckout();

    const unsubAcc = onSnapshot(
      doc(db, 'settings', 'paymentAccounts'),
      (snap) => {
        if (snap.exists()) {
          setPaymentAccounts(normalizePaymentAccounts(snap.data() as Record<string, unknown>));
        }
      },
      () => {}
    );

    const subId = subscription?.id;
    const unsubSub = subId
      ? onSnapshot(
          doc(db, 'subscriptions', subId),
          (snap) => {
            if (snap.exists()) {
              setSubscription(snap.data() as Subscription);
            }
          },
          () => {}
        )
      : () => {};

    return () => {
      cancelled = true;
      unsubAcc();
      unsubSub();
    };
  }, [shopId, shopName, clientName, emailParam, phoneParam, cycleParam, amountParam, serviceNameParam, subscription?.id]);

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 p-4 text-center">
        <div className="max-w-sm rounded-2xl bg-white p-6 shadow-lg border border-rose-200">
          <p className="text-sm font-bold text-rose-700">{error}</p>
        </div>
      </div>
    );
  }

  if (!ready || !userProfile || !subscription) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-slate-50 gap-3 p-4">
        <Loader2 className="h-8 w-8 animate-spin text-[#0B2447]" />
        <p className="text-sm font-semibold text-slate-600">Opening Hasanah Pay Gateway...</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-[#07172E] via-[#0B2447] to-[#11395E] flex flex-col items-center justify-center p-4">
      <div className="mb-4 flex items-center gap-2 text-xs font-semibold text-amber-200/90">
        <ShieldCheck className="h-4 w-4 text-[#E5A93B]" />
        <span>Hasanah Pay Secure Gateway · Verified Merchant: {shopName}</span>
      </div>

      {!sheetOpen && (
        <div className="max-w-md w-full rounded-3xl bg-white p-6 text-center shadow-2xl border border-slate-200 space-y-4">
          {subscription.status === 'active' ? (
            <CheckCircle2 className="h-14 w-14 text-emerald-600 mx-auto" />
          ) : submittedDone ? (
            <Loader2 className="h-12 w-12 animate-spin text-amber-500 mx-auto" />
          ) : (
            <CheckCircle2 className="h-12 w-12 text-slate-400 mx-auto" />
          )}

          <div>
            <h2 className="text-lg font-bold text-[#0B2447]">
              {subscription.status === 'active'
                ? 'Payment Verified & Activated!'
                : submittedDone
                  ? 'Verifying Payment...'
                  : 'Checkout Closed'}
            </h2>
            <p className="text-xs text-slate-600 mt-1">
              {subscription.status === 'active'
                ? `Your ${subscription.serviceName} is now Active! You can return to ${shopName} ERP.`
                : submittedDone
                  ? 'Waiting for instant SMS auto-verification or admin approval. Keep this tab open or return to your ERP.'
                  : `You can re-open the gateway or return to your ${shopName} ERP.`}
            </p>
          </div>

          {submittedDone && (
            <div className="rounded-2xl bg-slate-50 border border-slate-100 p-3.5 text-left text-xs space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-slate-600">1. Payment Submitted</span>
                <span className="font-bold text-emerald-600">✓ Done</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-600">2. SMS / Admin Verification</span>
                <span className={subscription.status === 'active' ? 'font-bold text-emerald-600' : 'font-bold text-amber-600'}>
                  {subscription.status === 'active' ? '✓ Verified' : '⏳ Checking...'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-600">3. Plan &amp; Invoice Ready</span>
                <span className={subscription.status === 'active' ? 'font-bold text-emerald-600' : 'font-bold text-slate-400'}>
                  {subscription.status === 'active' ? '✓ Active' : 'Pending'}
                </span>
              </div>
            </div>
          )}

          <div className="flex justify-center gap-2 pt-1">
            {subscription.status !== 'active' && (
              <button
                type="button"
                onClick={() => setSheetOpen(true)}
                className="px-4 py-2.5 rounded-xl border border-slate-200 bg-white text-[#0B2447] text-xs font-bold hover:bg-slate-50"
              >
                Re-open Gateway
              </button>
            )}
            <button
              type="button"
              onClick={() => window.close()}
              className="px-4 py-2.5 rounded-xl bg-[#0B2447] text-white text-xs font-bold hover:bg-[#13386B]"
            >
              Return to ERP
            </button>
          </div>
        </div>
      )}

      <GatewayCheckoutSheet
        open={sheetOpen}
        onClose={() => {
          setSheetOpen(false);
          setSubmittedDone(true);
        }}
        subscription={subscription}
        payableSubscriptions={[subscription]}
        userProfile={userProfile}
        paymentAccounts={paymentAccounts}
      />
    </div>
  );
}

export default function ErpCheckoutPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-slate-50">
          <Loader2 className="h-8 w-8 animate-spin text-[#0B2447]" />
        </div>
      }
    >
      <ErpCheckoutInner />
    </Suspense>
  );
}
