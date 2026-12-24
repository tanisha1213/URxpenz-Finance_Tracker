export const PLANS = [
  {
    id: 'kickstart',
    playStoreId: 'urxpenz_kickstart_1m',
    name: 'Kickstart',
    duration: '30 days',
    price: 45,
    perMonth: 45,
    tag: '1 month',
    badgeClass: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
  },
  {
    id: 'quarterly',
    playStoreId: 'urxpenz_pro_3m',
    name: 'Quarterly',
    duration: '90 days',
    price: 119,
    perMonth: 39,
    tag: '13% savings',
    badgeClass: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
  },
  {
    id: 'half_yearly',
    playStoreId: 'urxpenz_pro_6m',
    name: 'Half-yearly',
    duration: '180 days',
    price: 199,
    perMonth: 33,
    tag: '26% savings',
    badgeClass: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
  },
  {
    id: 'annual',
    playStoreId: 'urxpenz_annual_1y',
    name: 'Annual Pro',
    duration: '365 days',
    price: 349,
    perMonth: 29,
    tag: '35% savings',
    badgeClass: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800 font-semibold'
  }
];

const PLAN_LABELS = {
  kickstart: 'Kickstart Plan',
  quarterly: 'Quarterly Pro',
  half_yearly: 'Half-Yearly Pro',
  annual: 'Annual Pro',
  '60_day_trial': '60-Day Free Trial',
  '70_day_trial': '70-Day Referral Trial',
  basic: 'Basic Plan'
};

export const getPlanLabel = (planId, fallback = 'Pro Plan') =>
  PLAN_LABELS[planId] || PLANS.find((p) => p.id === planId)?.name || fallback;

export const getRemainingDays = (expiresAt) => {
  if (!expiresAt) return 0;
  const diff = new Date(expiresAt).getTime() - Date.now();
  return Math.max(0, Math.ceil(diff / (1000 * 60 * 60 * 24)));
};

export const formatPlanDate = (isoDate) => {
  if (!isoDate) return '';
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
};
