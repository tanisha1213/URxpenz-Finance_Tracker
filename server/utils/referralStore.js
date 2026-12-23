import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { supabase } from '../config/supabase.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const isServerless = process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME;
const DATA_DIR = isServerless ? '/tmp' : path.join(__dirname, '..', 'data');
const REFERRALS_FILE = path.join(DATA_DIR, 'referrals.json');
let inMemoryStore = {};

// Ensure data directory exists
if (!fs.existsSync(DATA_DIR)) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  } catch (e) {
    // ignore
  }
}

// Read referrals store with memory caching
const readStore = () => {
  try {
    if (fs.existsSync(REFERRALS_FILE)) {
      const content = fs.readFileSync(REFERRALS_FILE, 'utf8');
      const parsed = JSON.parse(content || '{}');
      inMemoryStore = { ...inMemoryStore, ...parsed };
    }
    return inMemoryStore;
  } catch (err) {
    return inMemoryStore;
  }
};

// Write referrals store
const writeStore = (data) => {
  try {
    inMemoryStore = { ...inMemoryStore, ...data };
    fs.writeFileSync(REFERRALS_FILE, JSON.stringify(data, null, 2), 'utf8');
  } catch (err) {
    // If filesystem write fails on serverless, in-memory store remains active
    inMemoryStore = { ...inMemoryStore, ...data };
  }
};

/**
 * Generate a clean, human-readable referral code for a user
 * Example: XP-TANIS7A
 */
/**
 * Extract clean 2-3 uppercase initials from user name or email
 */
export const getUserInitials = (name = '', email = '') => {
  const cleanName = (name || '').trim().replace(/[^a-zA-Z\s]/g, '');
  if (cleanName) {
    const parts = cleanName.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      // First letter of each word (e.g., Tanisha Gandhi -> TG, John Doe -> JD)
      const initials = parts.map(p => p[0]).join('').slice(0, 3).toUpperCase();
      if (initials.length >= 2) return initials;
    } else if (parts.length === 1) {
      // Single name: first two letters (e.g., Tanisha -> TA, Rahul -> RA)
      if (parts[0].length >= 2) {
        return parts[0].substring(0, 2).toUpperCase();
      }
      return (parts[0][0] + 'X').toUpperCase();
    }
  }

  // Fallback to email username if name is not set
  if (email && typeof email === 'string' && email.includes('@')) {
    const emailPrefix = email.split('@')[0].replace(/[^a-zA-Z]/g, '');
    if (emailPrefix.length >= 2) {
      return emailPrefix.substring(0, 2).toUpperCase();
    }
  }

  return 'UR';
};

/**
 * Generate a clean, human-readable referral code containing the user's initials
 * Example: UR-TG7K9, UR-TA8F2, UR-JD91C
 */
export const generateCode = (userId = '', name = '', email = '') => {
  const initials = getUserInitials(name, email);
  
  // Deterministic clean alphanumeric suffix from userId
  let seed = '';
  if (userId) {
    seed = String(userId).replace(/[^a-zA-Z0-9]/g, '');
  }
  if (seed.length < 4) {
    seed = ((name || '') + (email || '') + 'UR2026').replace(/[^a-zA-Z0-9]/g, '');
  }
  const cleanSuffix = seed.toUpperCase().slice(-4);
  
  return `UR-${initials}${cleanSuffix}`;
};

/**
 * Get or initialize referral data for a given user
 * Optionally merges persistent fields from Supabase `users` row (`dbUser`)
 */
export const getUserReferralData = (userId, userName = '', userEmail = '', dbUser = null) => {
  if (!userId) {
    return {
      referralCode: 'URXPENZ-PROMO',
      referralCount: 0,
      discountPercent: 0,
      maxReferrals: 5,
      friendsReferred: [],
      hasReferralBonus: false
    };
  }

  const store = readStore();
  let userRef = store[userId];

  const dbCode = dbUser?.referralCode && !dbUser.referralCode.startsWith('XP-') ? dbUser.referralCode : null;
  const dbCount = typeof dbUser?.referralCount === 'number' ? dbUser.referralCount : null;
  const dbFriends = Array.isArray(dbUser?.friendsReferred) ? dbUser.friendsReferred : null;

  const effectiveCount = dbCount !== null ? dbCount : (userRef?.referralCount || 0);
  const effectiveFriends = dbFriends !== null ? dbFriends : (userRef?.friendsReferred || []);
  const effectiveBonus = typeof dbUser?.hasReferralBonus === 'boolean'
    ? dbUser.hasReferralBonus
    : (userRef?.hasReferralBonus || false);

  // If user has no referral code OR has legacy "XP-" code, regenerate with new initials format
  if (dbCode || !userRef || !userRef.referralCode || userRef.referralCode.startsWith('XP-') || dbCount !== null) {
    const code = dbCode || (userRef?.referralCode && !userRef.referralCode.startsWith('XP-')
      ? userRef.referralCode
      : generateCode(userId, userName || dbUser?.name, userEmail || dbUser?.email));

    userRef = {
      ...(userRef || {}),
      referralCode: code,
      referralCount: effectiveCount,
      discountPercent: Math.min(effectiveCount * 5, 25),
      maxReferrals: 5,
      friendsReferred: effectiveFriends,
      hasReferralBonus: effectiveBonus,
      lastDiscountUsed: dbUser?.lastDiscountUsed ?? userRef?.lastDiscountUsed ?? 0,
      lastDiscountUsedAt: dbUser?.lastDiscountUsedAt ?? userRef?.lastDiscountUsedAt ?? null,
      updatedAt: new Date().toISOString()
    };
    store[userId] = userRef;
    writeStore(store);
  } else {
    // Recalculate discountPercent based on count
    userRef.discountPercent = Math.min((userRef.referralCount || 0) * 5, 25);
    userRef.maxReferrals = 5;
  }

  return userRef;
};

/**
 * Persist generated referralCode to Supabase if missing (best-effort)
 */
export const syncUserReferralCodeToDb = async (userId, referralCode) => {
  if (!userId || !referralCode) return;
  try {
    await supabase
      .from('users')
      .update({ referralCode })
      .eq('id', userId);
  } catch (err) {
    // Ignored if column does not exist yet
  }
};

/**
 * Find a referrer by their referral code (case-insensitive)
 */
export const findReferrerByCode = (code) => {
  if (!code || typeof code !== 'string') return null;
  const normalized = code.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  const normalizedNoHyphen = normalized.replace(/-/g, '');
  const store = readStore();

  for (const [userId, record] of Object.entries(store)) {
    if (record?.referralCode) {
      const regCode = record.referralCode.toUpperCase();
      const regNoHyphen = regCode.replace(/-/g, '');
      if (regCode === normalized || regNoHyphen === normalizedNoHyphen) {
        return {
          userId,
          ...record
        };
      }
    }
  }

  // Graceful fallback for valid referral codes on cold serverless restarts
  if (
    normalized.startsWith('UR-') ||
    normalized.startsWith('XP-') ||
    normalized === 'URXPENZ' ||
    normalized === 'URXPENZ-PROMO'
  ) {
    return {
      userId: `referrer_${normalizedNoHyphen.toLowerCase()}`,
      referralCode: normalized,
      isPatternMatched: true
    };
  }

  return null;
};

/**
 * Async lookup checking Supabase users first so referrals survive serverless cold starts
 */
export const findReferrerByCodeAsync = async (code) => {
  if (!code || typeof code !== 'string') return null;
  const normalized = code.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  const normalizedNoHyphen = normalized.replace(/-/g, '');

  try {
    // 1. Direct lookup if referralCode column is populated
    const { data: exactUsers, error: exactErr } = await supabase
      .from('users')
      .select('*')
      .ilike('referralCode', normalized)
      .limit(1);

    if (!exactErr && exactUsers && exactUsers.length > 0) {
      const row = exactUsers[0];
      const refData = getUserReferralData(row.id, row.name, row.email, row);
      return { userId: row.id, ...refData };
    }
  } catch (err) {
    // Column might not exist yet; continue to deterministic scan
  }

  try {
    // 2. Deterministic scan for users whose referralCode column isn't populated yet
    const { data: allUsers, error: listErr } = await supabase
      .from('users')
      .select('id, name, email');

    if (!listErr && Array.isArray(allUsers)) {
      for (const row of allUsers) {
        const computed = generateCode(row.id, row.name, row.email).toUpperCase();
        if (computed === normalized || computed.replace(/-/g, '') === normalizedNoHyphen) {
          const refData = getUserReferralData(row.id, row.name, row.email);
          await syncUserReferralCodeToDb(row.id, computed);
          return { userId: row.id, ...refData };
        }
      }
    }
  } catch (err) {
    // Fall back to local store
  }

  return findReferrerByCode(code);
};

/**
 * Record a successful referral when a new user signs up with a valid code
 * Referrer gets +5% discount (capped at 5 referrals = 25% OFF)
 */
export const recordReferralSignup = ({ referrerId, newUserId, newUserName, newUserEmail }) => {
  if (!referrerId || !newUserId || referrerId === newUserId) return null;

  const store = readStore();
  const referrer = store[referrerId] || getUserReferralData(referrerId);

  // Prevent duplicate credit for the same new user
  const alreadyReferred = (referrer.friendsReferred || []).some(
    (f) => f.userId === newUserId || (newUserEmail && f.email === newUserEmail)
  );

  if (!alreadyReferred) {
    const currentCount = Number(referrer.referralCount) || 0;
    const newCount = Math.min(currentCount + 1, 5); // Capped at 5 friends max
    const newDiscount = newCount * 5; // 5%, 10%, 15%, 20%, 25%

    const maskedEmail = newUserEmail 
      ? newUserEmail.replace(/^(.)(.*)(@.*)$/, (_, a, b, c) => `${a}${'*'.repeat(Math.min(b.length, 5))}${c}`)
      : 'Friend';

    const updatedFriends = [
      ...(referrer.friendsReferred || []),
      {
        userId: newUserId,
        name: newUserName || 'URxpenz Member',
        emailMasked: maskedEmail,
        joinedAt: new Date().toISOString()
      }
    ];

    store[referrerId] = {
      ...referrer,
      referralCount: newCount,
      discountPercent: newDiscount,
      friendsReferred: updatedFriends,
      updatedAt: new Date().toISOString()
    };

    // Mark the new user as having received the 10-day bonus trial
    const newUserRecord = store[newUserId] || getUserReferralData(newUserId, newUserName);
    store[newUserId] = {
      ...newUserRecord,
      hasReferralBonus: true,
      referredBy: referrerId,
      bonusTrialDays: 10,
      updatedAt: new Date().toISOString()
    };

    writeStore(store);
    return store[referrerId];
  }

  return referrer;
};

/**
 * Async version that loads & persists referral credit in Supabase `users` table
 */
export const recordReferralSignupAsync = async ({ referrerId, newUserId, newUserName, newUserEmail }) => {
  if (!referrerId || !newUserId || referrerId === newUserId) return null;

  const isRealUserId = !String(referrerId).startsWith('referrer_');
  if (isRealUserId) {
    try {
      const { data: dbReferrer, error } = await supabase
        .from('users')
        .select('*')
        .eq('id', referrerId)
        .single();
      if (!error && dbReferrer) {
        getUserReferralData(referrerId, dbReferrer.name, dbReferrer.email, dbReferrer);
      }
    } catch (err) {
      // ignore
    }
  }

  const updatedReferrer = recordReferralSignup({
    referrerId,
    newUserId,
    newUserName,
    newUserEmail
  });

  if (isRealUserId && updatedReferrer) {
    try {
      await supabase
        .from('users')
        .update({
          referralCode: updatedReferrer.referralCode,
          referralCount: updatedReferrer.referralCount,
          friendsReferred: updatedReferrer.friendsReferred
        })
        .eq('id', referrerId);
    } catch (err) {
      // Ignored if migration SQL hasn't been run yet
    }
  }

  try {
    const newRef = getUserReferralData(newUserId, newUserName, newUserEmail);
    await supabase
      .from('users')
      .update({
        referralCode: newRef.referralCode,
        hasReferralBonus: true,
        referredBy: referrerId
      })
      .eq('id', newUserId);
  } catch (err) {
    // Ignored if column missing
  }

  return updatedReferrer;
};

/**
 * Consume referral discount when the user uses it to purchase / upgrade a plan
 * (One-time next-purchase discount)
 */
export const consumeReferralDiscount = (userId) => {
  if (!userId) return null;
  const store = readStore();
  const userRecord = store[userId];
  if (!userRecord) return null;

  const previousDiscount = userRecord.discountPercent || 0;

  // Reset discount and count for next referral cycle
  store[userId] = {
    ...userRecord,
    lastDiscountUsed: previousDiscount,
    lastDiscountUsedAt: new Date().toISOString(),
    referralCount: 0,
    discountPercent: 0,
    updatedAt: new Date().toISOString()
  };

  writeStore(store);
  return store[userId];
};

/**
 * Async version that resets referral discount in both store and Supabase
 */
export const consumeReferralDiscountAsync = async (userId) => {
  if (!userId) return null;

  let previousDiscount = 0;
  try {
    const { data: dbUser, error } = await supabase
      .from('users')
      .select('*')
      .eq('id', userId)
      .single();
    if (!error && dbUser) {
      const hydrated = getUserReferralData(userId, dbUser.name, dbUser.email, dbUser);
      previousDiscount = hydrated?.discountPercent || 0;
    }
  } catch (err) {
    // ignore
  }

  const consumed = consumeReferralDiscount(userId);
  const usedDiscount = consumed?.lastDiscountUsed || previousDiscount;
  const usedAt = consumed?.lastDiscountUsedAt || new Date().toISOString();

  try {
    await supabase
      .from('users')
      .update({
        referralCount: 0,
        lastDiscountUsed: usedDiscount,
        lastDiscountUsedAt: usedAt
      })
      .eq('id', userId);
  } catch (err) {
    // Ignored if column missing
  }

  return consumed;
};
