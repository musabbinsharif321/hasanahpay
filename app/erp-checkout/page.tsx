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
import { CheckCircle2, Loader2 } from 'lucide-react';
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

    return () => {
      cancelled = true;
      unsubAcc();
    };
  }, [shopId, shopName, clientName, emailParam, phoneParam, cycleParam, amountParam, serviceNameParam]);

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
    <div className="min-h-screen bg-slate-100 flex items-center justify-center p-4">
      {!sheetOpen && (
        <div className="max-w-md w-full rounded-3xl bg-white p-6 text-center shadow-xl border border-slate-200 space-y-3">
          <CheckCircle2 className="h-12 w-12 text-emerald-600 mx-auto" />
          <h2 className="text-lg font-bold text-[#0B2447]">
            {submittedDone ? 'Payment Submitted!' : 'Checkout Closed'}
          </h2>
          <p className="text-xs text-slate-600">
            You can close this tab and return to your {shopName} ERP.
          </p>
          <div className="flex justify-center gap-2 pt-2">
            <button
              type="button"
              onClick={() => setSheetOpen(true)}
              className="px-4 py-2 rounded-xl bg-[#0B2447] text-white text-xs font-bold"
            >
              Re-open Gateway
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
