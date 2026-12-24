import crypto from 'crypto';
import User from '../models/User.js';
import { getUserSubscription, SUBSCRIPTION_PLANS, BASIC_TIER_LIMITS } from '../utils/subscriptionHelper.js';
import { getStoredSubscription, saveStoredSubscription } from '../utils/subscriptionStore.js';
import { getUserReferralData, consumeReferralDiscountAsync } from '../utils/referralStore.js';
import { supabase } from '../config/supabase.js';

/**
 * Get current user's membership and subscription status
 */
export const getSubscriptionStatus = async (req, res) => {
  try {
    const user = await User.findById(req.userId);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const subscription = getUserSubscription(user);
    const referral = getUserReferralData(req.userId, user.name, user.email, user);

    return res.status(200).json({
      success: true,
      subscription,
      referral,
      plans: SUBSCRIPTION_PLANS,
      limits: BASIC_TIER_LIMITS,
      paymentConfig: {
        razorpayKeyId: process.env.RAZORPAY_KEY_ID?.trim() || null,
        isLive: !!(process.env.RAZORPAY_KEY_ID?.trim() && process.env.RAZORPAY_KEY_SECRET?.trim())
      }
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message || 'Failed to fetch subscription status'
    });
  }
};

/**
 * Create a Razorpay Order for a subscription plan
 */
export const createRazorpayOrder = async (req, res) => {
  try {
    const { planId } = req.body;
    const plan = SUBSCRIPTION_PLANS[planId];
    if (!plan) {
      return res.status(400).json({
        success: false,
        message: 'Invalid subscription plan'
      });
    }

    const dbUser = await User.findById(req.userId);
    const referral = getUserReferralData(req.userId, dbUser?.name, dbUser?.email, dbUser);
    const discountPercent = referral?.discountPercent || 0; // 0, 5, 10, 15, 20, 25
    const originalPrice = plan.price;
    const discountAmount = discountPercent > 0 ? Math.round((originalPrice * discountPercent) / 100) : 0;
    const finalPrice = Math.max(1, originalPrice - discountAmount);

    const pricing = {
      originalPrice,
      finalPrice,
      discountPercent,
      discountAmount
    };

    const keyId = process.env.RAZORPAY_KEY_ID?.trim();
    const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim();

    if (!keyId || !keySecret) {
      return res.status(200).json({
        success: true,
        isConfigured: false,
        plan,
        pricing,
        message: 'Payment gateway is being initialized. All users currently enjoy 60-70 days of free Pro trial access!'
      });
    }

    const amountPaise = Math.round(finalPrice * 100);
    if (amountPaise < 100) {
      return res.status(400).json({
        success: false,
        message: 'Minimum order amount is ₹1 (100 paise).'
      });
    }

    // Call Razorpay API to generate order
    const authHeader = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const orderData = {
      amount: amountPaise, // Amount in paise (discounted)
      currency: 'INR',
      receipt: `rcpt_${req.userId.slice(0, 8)}_${Date.now().toString().slice(-6)}`,
      notes: {
        userId: req.userId,
        planId: plan.id,
        planName: plan.name,
        discountPercent: `${discountPercent}%`,
        discountAmount: `₹${discountAmount}`,
        finalPrice: `₹${finalPrice}`
      }
    };

    const response = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Basic ${authHeader}`
      },
      body: JSON.stringify(orderData)
    });

    const order = await response.json();

    if (!response.ok) {
      const apiErr = new Error(order.error?.description || 'Razorpay order creation failed');
      apiErr.statusCode = response.status === 401 ? 401 : 500;
      apiErr.isGatewayError = true;
      throw apiErr;
    }

    return res.status(200).json({
      success: true,
      isDemoMode: false,
      order_id: order.id,
      amount: order.amount,
      currency: order.currency,
      order,
      keyId,
      plan,
      pricing
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      ...(error.isGatewayError ? { isGatewayError: true } : {}),
      message: error.message || 'Failed to create payment order'
    });
  }
};

/**
 * Verify Razorpay payment signature & activate membership
 */
export const verifyRazorpayPayment = async (req, res) => {
  try {
    const { planId, razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;

    const plan = SUBSCRIPTION_PLANS[planId];
    if (!plan) {
      return res.status(400).json({ success: false, message: 'Invalid plan' });
    }

    const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim();
    if (!keySecret || !razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({
        success: false,
        message: 'Payment verification failed: Incomplete payment data or gateway unconfigured.'
      });
    }

    const generatedSignature = crypto
      .createHmac('sha256', keySecret)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest('hex');

    const expectedBuf = Buffer.from(generatedSignature, 'utf8');
    const actualBuf = Buffer.from(String(razorpay_signature), 'utf8');
    const signaturesMatch =
      expectedBuf.length === actualBuf.length &&
      crypto.timingSafeEqual(expectedBuf, actualBuf);

    if (!signaturesMatch) {
      return res.status(400).json({
        success: false,
        message: 'Payment verification failed: Invalid cryptographic signature.'
      });
    }

    const user = await User.findById(req.userId);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const now = new Date();
    let baseDate = now;
    if (user.subscriptionExpiresAt && new Date(user.subscriptionExpiresAt) > now) {
      baseDate = new Date(user.subscriptionExpiresAt);
    }
    const newExpiresAt = new Date(baseDate.getTime() + plan.durationDays * 24 * 60 * 60 * 1000);

    const referralBefore = getUserReferralData(req.userId, user.name, user.email, user);
    const discountPercent = referralBefore?.discountPercent || 0;
    const discountAmount = discountPercent > 0 ? Math.round((plan.price * discountPercent) / 100) : 0;
    const amountPaid = Math.max(1, plan.price - discountAmount);

    const subscription = await activateProSubscription(req.userId, plan.id, newExpiresAt, {
      transactionId: razorpay_payment_id,
      gateway: 'Razorpay',
      amountPaid,
      discountPercent
    });

    // Consume one-time referral discount upon purchase
    await consumeReferralDiscountAsync(req.userId);
    const updatedUser = await User.findById(req.userId);
    const referral = getUserReferralData(req.userId, updatedUser?.name || user.name, updatedUser?.email || user.email, updatedUser);

    return res.status(200).json({
      success: true,
      message: `Payment verified! ${plan.name} is now active until ${newExpiresAt.toLocaleDateString('en-IN')}.`,
      subscription,
      referral
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message || 'Payment verification failed'
    });
  }
};

/**
 * Direct subscribe is disabled in production to protect subscription integrity.
 * All plan activations must go through verified payment transactions.
 */
export const subscribePlan = async (req, res) => {
  return res.status(403).json({
    success: false,
    message: 'Direct activation without verified payment is disabled. All users currently receive an automatic 60-day (or 70-day) free trial.'
  });
};

const activateProSubscription = async (reqUserId, planId, expiresAtDate, meta = {}) => {
  const user = await User.findById(reqUserId);
  if (!user) {
    const err = new Error('User not found');
    err.statusCode = 404;
    throw err;
  }

  const expiresIso = expiresAtDate.toISOString();
  const planMeta = SUBSCRIPTION_PLANS[planId];
  const storedPrev = getStoredSubscription(reqUserId);
  const existingHistory = Array.isArray(user.subscriptionHistory) && user.subscriptionHistory.length > 0
    ? user.subscriptionHistory
    : (Array.isArray(storedPrev?.subscriptionHistory) ? storedPrev.subscriptionHistory : []);

  const entryId = meta.transactionId || `${planId}_${expiresIso}`;
  const alreadyLogged = existingHistory.some((h) => h.id === entryId);
  const nextHistory = alreadyLogged
    ? existingHistory
    : [
        {
          id: entryId,
          planId,
          planName: planMeta?.name || planId,
          amountPaid: meta.amountPaid ?? planMeta?.price ?? null,
          discountPercent: meta.discountPercent || 0,
          gateway: meta.gateway || 'Verified Purchase',
          purchasedAt: new Date().toISOString(),
          expiresAt: expiresIso
        },
        ...existingHistory
      ].slice(0, 25);

  saveStoredSubscription(reqUserId, {
    subscriptionTier: 'pro',
    subscriptionPlan: planId,
    subscriptionExpiresAt: expiresIso,
    subscriptionHistory: nextHistory
  });

  try {
    await supabase
      .from('users')
      .update({
        subscriptionTier: 'pro',
        subscriptionPlan: planId,
        subscriptionExpiresAt: expiresIso
      })
      .eq('id', reqUserId);
  } catch (e) {
    // Ignored if column missing
  }

  // Update history separately so missing subscriptionHistory column never blocks Pro activation
  try {
    await supabase
      .from('users')
      .update({ subscriptionHistory: nextHistory })
      .eq('id', reqUserId);
  } catch (e) {
    // Ignored if column missing
  }

  user.subscriptionTier = 'pro';
  user.subscriptionPlan = planId;
  user.subscriptionExpiresAt = expiresIso;
  user.subscriptionHistory = nextHistory;

  return getUserSubscription(user);
};

const getGooglePlayAccessToken = async () => {
  let clientEmail = process.env.GOOGLE_PLAY_CLIENT_EMAIL;
  let privateKey = process.env.GOOGLE_PLAY_PRIVATE_KEY;

  if (process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON) {
    const parsed = JSON.parse(process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON);
    clientEmail = parsed.client_email;
    privateKey = parsed.private_key;
  }

  if (!clientEmail || !privateKey) {
    return null;
  }

  privateKey = privateKey.replace(/\\n/g, '\n');

  const nowSec = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const claim = Buffer.from(JSON.stringify({
    iss: clientEmail,
    scope: 'https://www.googleapis.com/auth/androidpublisher',
    aud: 'https://oauth2.googleapis.com/token',
    iat: nowSec,
    exp: nowSec + 3600
  })).toString('base64url');

  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${claim}`);
  const signature = signer.sign(privateKey, 'base64url');
  const jwt = `${header}.${claim}.${signature}`;

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt
    })
  });
  const tokenData = await tokenRes.json();
  if (!tokenRes.ok || !tokenData.access_token) {
    throw new Error(tokenData.error_description || 'Google Play OAuth token exchange failed');
  }
  return tokenData.access_token;
};

/**
 * Verify Google Play Store subscription purchase via Google Play Developer API
 */
export const verifyGooglePlayPurchase = async (req, res) => {
  try {
    const { planId, productId, purchaseToken, packageName, appliedOfferId, orderId } = req.body;
    const plan = SUBSCRIPTION_PLANS[planId];

    if (!plan || !purchaseToken) {
      return res.status(400).json({
        success: false,
        message: 'Incomplete Google Play purchase payload.'
      });
    }

    const accessToken = await getGooglePlayAccessToken();
    if (!accessToken) {
      return res.status(503).json({
        success: false,
        message: 'Google Play Developer API credentials (GOOGLE_PLAY_SERVICE_ACCOUNT_JSON) are not configured on the server yet.'
      });
    }

    const pkg = packageName || 'com.urxpenz.app';
    const verifyUrl = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(pkg)}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`;
    const verifyRes = await fetch(verifyUrl, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    const subData = await verifyRes.json();

    if (!verifyRes.ok) {
      throw new Error(subData.error?.message || 'Google Play receipt verification failed.');
    }

    const state = subData.subscriptionState;
    const validStates = ['SUBSCRIPTION_STATE_ACTIVE', 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD'];
    if (!validStates.includes(state)) {
      return res.status(400).json({
        success: false,
        message: `Subscription is not active (state: ${state || 'unknown'}).`
      });
    }

    const lineItem = Array.isArray(subData.lineItems)
      ? (subData.lineItems.find((li) => !productId || li.productId === productId) || subData.lineItems[0])
      : null;

    const expiryTime = lineItem?.expiryTime ? new Date(lineItem.expiryTime) : new Date(Date.now() + plan.durationDays * 24 * 60 * 60 * 1000);
    if (expiryTime <= new Date()) {
      return res.status(400).json({
        success: false,
        message: 'This Google Play subscription has expired.'
      });
    }

    const playOfferId = lineItem?.offerDetails?.offerId || appliedOfferId || null;
    const usedReferralOffer = !!(playOfferId && String(playOfferId).toLowerCase().startsWith('referral-'));
    const preUser = await User.findById(req.userId);
    const referralBefore = getUserReferralData(req.userId, preUser?.name, preUser?.email, preUser);
    const appliedDiscount = usedReferralOffer ? (referralBefore?.discountPercent || 0) : 0;
    const discountAmount = appliedDiscount > 0 ? Math.round((plan.price * appliedDiscount) / 100) : 0;
    const amountPaid = Math.max(1, plan.price - discountAmount);

    const subscription = await activateProSubscription(req.userId, plan.id, expiryTime, {
      transactionId: subData.latestOrderId || orderId || `GPA_${purchaseToken.slice(-10)}`,
      gateway: 'Google Play Billing',
      amountPaid,
      discountPercent: appliedDiscount
    });
    if (usedReferralOffer) {
      await consumeReferralDiscountAsync(req.userId);
    }

    const user = await User.findById(req.userId);
    const referral = getUserReferralData(req.userId, user?.name, user?.email, user);

    return res.status(200).json({
      success: true,
      message: `Google Play subscription verified! ${plan.name} is active until ${expiryTime.toLocaleDateString('en-IN')}.`,
      subscription,
      referral
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || 'Google Play purchase verification failed.'
    });
  }
};
