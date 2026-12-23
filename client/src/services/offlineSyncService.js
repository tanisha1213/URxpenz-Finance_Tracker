import API from './api'

const QUEUE_STORAGE_KEY = 'xpenz_offline_queue'
const CACHE_STORAGE_KEY = 'xpenz_cached_transactions'
const ACCOUNTS_CACHE_KEY = 'xpenz_cached_accounts'
const SUMMARY_CACHE_KEY = 'xpenz_cached_summary'

// Helper to safely parse JSON from localStorage
const getStoredArray = (key) => {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : []
  } catch (err) {
    console.warn(`Error reading ${key} from storage:`, err)
    return []
  }
}

// Helper to safely write JSON to localStorage
const setStoredArray = (key, data) => {
  try {
    localStorage.setItem(key, JSON.stringify(data))
  } catch (err) {
    console.warn(`Error writing ${key} to storage:`, err)
  }
}

export const getCachedAccounts = () => {
  return getStoredArray(ACCOUNTS_CACHE_KEY)
}

export const getCachedSummary = () => {
  try {
    const raw = localStorage.getItem(SUMMARY_CACHE_KEY)
    return raw ? JSON.parse(raw) : null
  } catch (err) {
    return null
  }
}

/**
 * Apply an income, expense, or transfer transaction delta immediately to locally cached
 * account balances and dashboard summary so users see updated amounts right away offline or optimistically.
 */
export const applyTransactionDeltaToLocalCache = (txData, syntheticTx = null) => {
  if (!txData) return null
  const amount = Number(txData.amount) || 0
  if (amount <= 0) return getCachedSummary()

  const type = txData.type || 'expense'
  const method = txData.paymentMethod || 'cash'
  const mainAccId = typeof txData.accountId === 'object' ? (txData.accountId?._id || txData.accountId?.id) : txData.accountId
  const toAccId = typeof txData.toAccountId === 'object' ? (txData.toAccountId?._id || txData.toAccountId?.id) : txData.toAccountId

  const applyAccountDelta = (accountsList) => {
    if (!Array.isArray(accountsList) || accountsList.length === 0) return accountsList
    const updated = accountsList.map((acc) => ({ ...acc }))

    const findTargetIndex = (id, preferCash) => {
      if (id) {
        const idx = updated.findIndex((a) => String(a._id || a.id) === String(id))
        if (idx !== -1) return idx
      }
      if (preferCash) {
        const cashIdx = updated.findIndex((a) => a.type === 'cash')
        if (cashIdx !== -1) return cashIdx
      } else {
        const bankIdx = updated.findIndex((a) => a.type === 'bank')
        if (bankIdx !== -1) return bankIdx
      }
      return 0
    }

    if (type === 'income') {
      const idx = findTargetIndex(mainAccId, method === 'cash')
      updated[idx].balance = (Number(updated[idx].balance) || 0) + amount
    } else if (type === 'expense') {
      const idx = findTargetIndex(mainAccId, method === 'cash')
      updated[idx].balance = (Number(updated[idx].balance) || 0) - amount
    } else if (type === 'transfer') {
      const fromIdx = findTargetIndex(mainAccId, method === 'cash')
      updated[fromIdx].balance = (Number(updated[fromIdx].balance) || 0) - amount
      if (toAccId) {
        const toIdx = updated.findIndex((a) => String(a._id || a.id) === String(toAccId))
        if (toIdx !== -1) {
          updated[toIdx].balance = (Number(updated[toIdx].balance) || 0) + amount
        }
      }
    }

    return updated
  }

  // 1. Update cached accounts
  const cachedAccounts = getCachedAccounts()
  const updatedAccounts = applyAccountDelta(cachedAccounts)
  if (Array.isArray(updatedAccounts) && updatedAccounts.length > 0) {
    setStoredArray(ACCOUNTS_CACHE_KEY, updatedAccounts)
  }

  // 2. Update cached dashboard summary
  const summary = getCachedSummary()
  if (summary && typeof summary === 'object') {
    const nextSummary = { ...summary }
    const summaryAccounts = applyAccountDelta(
      Array.isArray(summary.accounts) && summary.accounts.length > 0 ? summary.accounts : updatedAccounts
    )

    if (Array.isArray(summaryAccounts) && summaryAccounts.length > 0) {
      nextSummary.accounts = summaryAccounts
      nextSummary.totalBalance = summaryAccounts.reduce((s, a) => s + (Number(a.balance) || 0), 0)
      nextSummary.cashBalance = summaryAccounts
        .filter((a) => a.type === 'cash')
        .reduce((s, a) => s + (Number(a.balance) || 0), 0)
      nextSummary.bankBalance = summaryAccounts
        .filter((a) => a.type === 'bank')
        .reduce((s, a) => s + (Number(a.balance) || 0), 0)
    } else {
      const curTotal = Number(nextSummary.totalBalance) || 0
      if (type === 'income') nextSummary.totalBalance = curTotal + amount
      else if (type === 'expense') nextSummary.totalBalance = curTotal - amount
    }

    if (type === 'income') {
      nextSummary.totalIncome = (Number(nextSummary.totalIncome) || 0) + amount
      nextSummary.savings = (Number(nextSummary.totalIncome) || 0) - (Number(nextSummary.totalExpense) || 0)
    } else if (type === 'expense') {
      nextSummary.totalExpense = (Number(nextSummary.totalExpense) || 0) + amount
      nextSummary.savings = (Number(nextSummary.totalIncome) || 0) - (Number(nextSummary.totalExpense) || 0)
      if (Number(nextSummary.monthlyBudget) > 0) {
        nextSummary.budgetRemaining = Number(nextSummary.monthlyBudget) - Number(nextSummary.totalExpense)
      }

      const txDate = txData.transactionDate ? new Date(txData.transactionDate) : new Date()
      const now = new Date()
      const isToday =
        txDate.getFullYear() === now.getFullYear() &&
        txDate.getMonth() === now.getMonth() &&
        txDate.getDate() === now.getDate()

      if (isToday && Number(nextSummary.dailyBudget) > 0) {
        nextSummary.todaySpent = (Number(nextSummary.todaySpent) || 0) + amount
        nextSummary.todayRemaining = Number(nextSummary.dailyBudget) - nextSummary.todaySpent
        nextSummary.todaySaved = nextSummary.todaySpent <= Number(nextSummary.dailyBudget)
          ? Math.max(0, Number(nextSummary.dailyBudget) - nextSummary.todaySpent)
          : 0
        nextSummary.isOverspentToday = nextSummary.todaySpent > Number(nextSummary.dailyBudget)
      }
    }

    if (syntheticTx) {
      const prevRecent = Array.isArray(nextSummary.recentTransactions) ? nextSummary.recentTransactions : []
      nextSummary.recentTransactions = [
        syntheticTx,
        ...prevRecent.filter((t) => (t._id || t.id) !== (syntheticTx._id || syntheticTx.id))
      ].slice(0, 5)
    }

    try {
      localStorage.setItem(SUMMARY_CACHE_KEY, JSON.stringify(nextSummary))
    } catch (e) {
      console.warn('Error writing summary cache:', e)
    }
    return nextSummary
  }

  return null
}

/**
 * Check if the browser currently has network connectivity
 */
export const isOnline = () => {
  return typeof navigator !== 'undefined' ? navigator.onLine : true
}

/**
 * Get current list of pending offline transactions
 */
export const getOfflineQueue = () => {
  return getStoredArray(QUEUE_STORAGE_KEY)
}

/**
 * Save recent transactions to local cache for offline browsing
 */
export const cacheTransactions = (transactions) => {
  if (!Array.isArray(transactions)) return
  // Cache the most recent 150 items to keep storage lightweight
  setStoredArray(CACHE_STORAGE_KEY, transactions.slice(0, 150))
}

/**
 * Retrieve cached transactions combined with pending offline transactions
 */
export const getCachedTransactions = () => {
  const cached = getStoredArray(CACHE_STORAGE_KEY)
  const queue = getStoredArray(QUEUE_STORAGE_KEY)

  // Format queued items as synthetic transactions
  const pendingTxs = queue.map((item) => ({
    _id: item.tempId,
    id: item.tempId,
    title: item.data.title || 'Untitled Expense',
    amount: Number(item.data.amount) || 0,
    type: item.data.type || 'expense',
    category: item.data.category || 'Other',
    paymentMethod: item.data.paymentMethod || 'cash',
    transactionDate: item.data.transactionDate || new Date().toISOString(),
    description: item.data.description || '',
    isOfflinePending: true,
    createdAt: item.createdAt || new Date().toISOString()
  }))

  // Deduplicate and place pending items on top
  const combined = [...pendingTxs, ...cached.filter((c) => !queue.some((q) => q.tempId === c._id))]
  return combined
}

/**
 * Add a new transaction to the offline queue
 */
export const enqueueOfflineTransaction = (transactionData) => {
  const tempId = `offline_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`
  const queue = getOfflineQueue()

  const queueItem = {
    tempId,
    data: {
      ...transactionData,
      amount: Number(transactionData.amount) || 0
    },
    createdAt: new Date().toISOString()
  }

  queue.push(queueItem)
  setStoredArray(QUEUE_STORAGE_KEY, queue)

  const syntheticTx = {
    _id: tempId,
    id: tempId,
    ...queueItem.data,
    isOfflinePending: true,
    createdAt: queueItem.createdAt
  }

  // Update cached list with this pending item
  const cached = getStoredArray(CACHE_STORAGE_KEY)
  setStoredArray(CACHE_STORAGE_KEY, [syntheticTx, ...cached.slice(0, 149)])

  // Immediately deduct/add transaction amount in cached account balances & dashboard summary
  applyTransactionDeltaToLocalCache(queueItem.data, syntheticTx)

  // Emit event so UI components can react
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('xpenz-offline-queue-updated', {
        detail: { count: queue.length, item: syntheticTx }
      })
    )
  }

  return syntheticTx
}

let isSyncing = false

/**
 * Process the offline queue and upload each transaction to Supabase / Backend
 */
export const syncOfflineQueue = async (onProgress = null) => {
  if (isSyncing || !isOnline()) return { synced: 0, failed: 0, remaining: getOfflineQueue().length }

  const queue = getOfflineQueue()
  if (queue.length === 0) return { synced: 0, failed: 0, remaining: 0 }

  isSyncing = true
  let syncedCount = 0
  let failedCount = 0
  const remainingQueue = []

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('xpenz-sync-started', { detail: { total: queue.length } }))
  }

  for (let i = 0; i < queue.length; i++) {
    const item = queue[i]
    try {
      if (onProgress) onProgress(i + 1, queue.length)
      const res = await API.post('/transactions', item.data)
      const serverTx = res.data?.data || res.data

      // Replace tempId in cached transactions with real server transaction
      const cached = getStoredArray(CACHE_STORAGE_KEY)
      const updatedCache = cached.map((c) => (c._id === item.tempId ? serverTx : c))
      setStoredArray(CACHE_STORAGE_KEY, updatedCache)

      syncedCount++
    } catch (err) {
      console.error(`Failed to sync offline transaction ${item.tempId}:`, err)
      // Keep in queue to retry on next connectivity cycle
      remainingQueue.push(item)
      failedCount++
    }
  }

  setStoredArray(QUEUE_STORAGE_KEY, remainingQueue)
  isSyncing = false

  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('xpenz-offline-synced', {
        detail: {
          synced: syncedCount,
          failed: failedCount,
          remaining: remainingQueue.length
        }
      })
    )
    window.dispatchEvent(
      new CustomEvent('xpenz-offline-queue-updated', {
        detail: { count: remainingQueue.length }
      })
    )
  }

  return { synced: syncedCount, failed: failedCount, remaining: remainingQueue.length }
}

/**
 * Initialize fully automatic sync listeners
 * Triggers seamlessly on:
 * 1. Network 'online' events
 * 2. Tab/screen refocus (visibilitychange)
 * 3. 10-second background polling whenever items are pending
 * 4. App launch
 */
export const initOfflineSyncListener = () => {
  if (typeof window === 'undefined') return

  const triggerAutoSync = () => {
    if (isOnline() && getOfflineQueue().length > 0) {
      syncOfflineQueue()
    }
  }

  // 1. Trigger immediately when internet connectivity is restored
  window.addEventListener('online', () => {
    console.log('[OfflineSync] Connection restored. Automatically syncing pending transactions...')
    window.dispatchEvent(new CustomEvent('xpenz-connection-restored'))
    triggerAutoSync()
  })

  window.addEventListener('offline', () => {
    console.log('[OfflineSync] App is offline. Offline queue active.')
    window.dispatchEvent(new CustomEvent('xpenz-connection-lost'))
  })

  // 2. Trigger when user returns to app / unlocks screen
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      triggerAutoSync()
    }
  })

  // 3. Background heartbeat: automatically checks every 10 seconds for any unsynced records
  setInterval(() => {
    triggerAutoSync()
  }, 10000)

  // 4. Initial check on startup
  if (isOnline()) {
    setTimeout(() => {
      triggerAutoSync()
    }, 1500)
  }
}
