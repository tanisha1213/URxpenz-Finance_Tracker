import API from './api';

export const getBillingStatus = () =>
  API.get('/billing/status', { timeout: 15000 });

export const createPaymentOrder = (planId) =>
  API.post('/billing/create-order', { planId }, { timeout: 25000 });

export const verifyPaymentSignature = (verificationData) =>
  API.post('/billing/verify-payment', verificationData, { timeout: 25000 });

export const subscribePlan = (payload) => {
  const body = typeof payload === 'string' ? { planId: payload } : payload;
  return API.post('/billing/subscribe', body, { timeout: 20000 });
};

export const verifyPlayStorePurchase = (purchaseData) =>
  API.post('/billing/verify-play-store', purchaseData, { timeout: 25000 });

