import API, { isLikelyOnline, markNetworkOnline } from './api'

const QUEUE_STORAGE_KEY = 'xpenz_offline_queue'
const MUTATION_QUEUE_KEY = 'xpenz_offline_mutations'
const TEMP_ID_MAP_KEY = 'xpenz_offline_id_map'
const CACHE_STORAGE_KEY = 'xpenz_cached_transactions'
const ACCOUNTS_CACHE_KEY = 'xpenz_cached_accounts'
const SUMMARY_CACHE_KEY = 'xpenz_cached_summary'
const BUDGET_CACHE_KEY = 'xpenz_cached_budget'

// Helper to safely parse JSON array from localStorage
export const getStoredArray = (key) => {
  try {
    const raw = localStorage.getItem(key)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed : []
  } catch (err) {
    console.warn(`Error reading ${key} from storage:`, err)
    return []
  }
}

// Helper to safely write JSON array/object to localStorage
export const setStoredArray = (key, data) => {
  try {
    localStorage.setItem(key, JSON.stringify(data))
  } catch (err) {
    console.warn(`Error writing ${key} to storage:`, err)
  }
}

export const getStoredObject = (key) => {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch (err) {
    console.warn(`Error reading ${key} from storage:`, err)
    return null
  }
}

export const setStoredObject = (key, obj) => {
  try {
    localStorage.setItem(key, JSON.stringify(obj))
  } catch (err) {
    console.warn(`Error writing ${key} to storage:`, err)
  }
}

/**
 * Check if the device currently has usable network connectivity
 */
export const isOnline = () => {
  return isLikelyOnline()
}

export const getCachedAccounts = () => getStoredArray(ACCOUNTS_CACHE_KEY)

export const getCachedSummary = () => getStoredObject(SUMMARY_CACHE_KEY)

export const getCachedBudget = () => getStoredObject(BUDGET_CACHE_KEY)

/**
 * Get current list of pending offline transactions + mutations
 */
export const getOfflineQueue = () => {
  const legacyTxs = getStoredArray(QUEUE_STORAGE_KEY)
  const mutations = getStoredArray(MUTATION_QUEUE_KEY)
  return [...legacyTxs, ...mutations]
}

const emitQueueUpdated = (item = null) => {
  if (typeof window === 'undefined') return
  const count = getOfflineQueue().length
  window.dispatchEvent(
    new CustomEvent('xpenz-offline-queue-updated', {
      detail: { count, item }
    })
  )
}

/**
 * Save recent transactions to local cache for offline browsing
 */
export const cacheTransactions = (transactions) => {
  if (!Array.isArray(transactions)) return
  // Preserve unsynced offline items at the top until they sync
  const pendingMutations = getStoredArray(MUTATION_QUEUE_KEY).filter((m) => m.entity === 'transaction' && m.action === 'create' && m.localRecord)
  const pendingLegacy = getStoredArray(QUEUE_STORAGE_KEY)
  const existingPendingIds = new Set([
    ...pendingLegacy.map((q) => q.tempId),
    ...pendingMutations.map((m) => m.tempId)
  ])
  const existingCached = getStoredArray(CACHE_STORAGE_KEY).filter((c) => existingPendingIds.has(c._id || c.id))
  const merged = [...existingCached, ...transactions.filter((t) => !existingPendingIds.has(t._id || t.id))]
  setStoredArray(CACHE_STORAGE_KEY, merged.slice(0, 150))
}

/**
 * Retrieve cached transactions combined with pending offline transactions
 */
export const getCachedTransactions = () => {
  const cached = getStoredArray(CACHE_STORAGE_KEY)
  const legacyQueue = getStoredArray(QUEUE_STORAGE_KEY)

  const pendingLegacyTxs = legacyQueue.map((item) => ({
    _id: item.tempId,
    id: item.tempId,
    title: item.data.title || 'Untitled Expense',
    amount: Number(item.data.amount) || 0,
    type: item.data.type || 'expense',
    category: item.data.category || 'Other',
    paymentMethod: item.data.paymentMethod || 'cash',
    accountId: item.data.accountId,
    toAccountId: item.data.toAccountId,
    transactionDate: item.data.transactionDate || new Date().toISOString(),
    description: item.data.description || '',
    isOfflinePending: true,
    createdAt: item.createdAt || new Date().toISOString()
  }))

  return [...pendingLegacyTxs, ...cached.filter((c) => !legacyQueue.some((q) => q.tempId === c._id))]
}

/**
 * Apply (sign = 1) or revert (sign = -1) a transaction delta across locally cached
 * account balances and dashboard summary so balances reflect immediately offline or optimistically.
 */
export const applyTransactionDeltaToLocalCache = (txData, syntheticTx = null, sign = 1) => {
  if (!txData) return getCachedSummary()
  const rawAmount = Number(txData.amount) || 0
  if (rawAmount <= 0) return getCachedSummary()
  const amount = rawAmount * sign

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

  // 2. Update cached dashboard summary (initialize baseline if cache wasn't populated yet)
  const existingSummary = getCachedSummary()
  const baseAccounts =
    Array.isArray(existingSummary?.accounts) && existingSummary.accounts.length > 0
      ? existingSummary.accounts
      : cachedAccounts
  const baseTotalFromAccounts = Array.isArray(baseAccounts)
    ? baseAccounts.reduce((s, a) => s + (Number(a.balance) || 0), 0)
    : 0

  const summary = existingSummary && typeof existingSummary === 'object'
    ? existingSummary
    : {
        totalIncome: 0,
        totalExpense: 0,
        savings: 0,
        totalBalance: baseTotalFromAccounts,
        cashBalance: 0,
        bankBalance: 0,
        accounts: baseAccounts || [],
        monthlyBudget: 0,
        budgetRemaining: 0,
        dailyBudget: 0,
        todaySpent: 0,
        todayRemaining: 0,
        todaySaved: 0,
        isOverspentToday: false,
        recentTransactions: []
      }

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
    nextSummary.totalIncome = Math.max(0, (Number(nextSummary.totalIncome) || 0) + amount)
    nextSummary.savings = (Number(nextSummary.totalIncome) || 0) - (Number(nextSummary.totalExpense) || 0)
  } else if (type === 'expense') {
    nextSummary.totalExpense = Math.max(0, (Number(nextSummary.totalExpense) || 0) + amount)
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
      nextSummary.todaySpent = Math.max(0, (Number(nextSummary.todaySpent) || 0) + amount)
      nextSummary.todayRemaining = Number(nextSummary.dailyBudget) - nextSummary.todaySpent
      nextSummary.todaySaved = nextSummary.todaySpent <= Number(nextSummary.dailyBudget)
        ? Math.max(0, Number(nextSummary.dailyBudget) - nextSummary.todaySpent)
        : 0
      nextSummary.isOverspentToday = nextSummary.todaySpent > Number(nextSummary.dailyBudget)
    }
  }

  if (syntheticTx) {
    const prevRecent = Array.isArray(nextSummary.recentTransactions) ? nextSummary.recentTransactions : []
    if (sign === 1) {
      nextSummary.recentTransactions = [
        syntheticTx,
        ...prevRecent.filter((t) => (t._id || t.id) !== (syntheticTx._id || syntheticTx.id))
      ].slice(0, 5)
    } else {
      nextSummary.recentTransactions = prevRecent.filter((t) => (t._id || t.id) !== (syntheticTx._id || syntheticTx.id))
    }
  }

  setStoredObject(SUMMARY_CACHE_KEY, nextSummary)
  return nextSummary
}

/**
 * Sync cached accounts list back into cached dashboard summary totals
 */
export const syncAccountsIntoSummaryCache = (accountsList) => {
  if (!Array.isArray(accountsList)) return
  setStoredArray(ACCOUNTS_CACHE_KEY, accountsList)
  const summary = getCachedSummary() || {}
  const nextSummary = {
    ...summary,
    accounts: accountsList,
    totalBalance: accountsList.reduce((s, a) => s + (Number(a.balance) || 0), 0),
    cashBalance: accountsList.filter((a) => a.type === 'cash').reduce((s, a) => s + (Number(a.balance) || 0), 0),
    bankBalance: accountsList.filter((a) => a.type === 'bank').reduce((s, a) => s + (Number(a.balance) || 0), 0)
  }
  setStoredObject(SUMMARY_CACHE_KEY, nextSummary)
}

/**
 * Enqueue any generic API mutation (create / update / delete) for offline execution
 * and later sequential sync with tempId -> serverId resolution.
 */
export const enqueueOfflineMutation = ({
  method,
  url,
  data = null,
  entity,
  action = 'update',
  tempId = null,
  targetId = null,
  localRecord = null
}) => {
  const queue = getStoredArray(MUTATION_QUEUE_KEY)
  const item = {
    id: `mut_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    method: method.toLowerCase(),
    url,
    data,
    entity,
    action,
    tempId,
    targetId,
    localRecord,
    createdAt: new Date().toISOString()
  }

  queue.push(item)
  setStoredArray(MUTATION_QUEUE_KEY, queue)
  emitQueueUpdated(localRecord || item)
  return item
}

/**
 * Add a new transaction to the offline queue (compatible with existing callers)
 */
export const enqueueOfflineTransaction = (transactionData) => {
  const tempId = `offline_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`
  const cleanData = {
    ...transactionData,
    amount: Number(transactionData.amount) || 0
  }

  const syntheticTx = {
    _id: tempId,
    id: tempId,
    ...cleanData,
    isOfflinePending: true,
    createdAt: new Date().toISOString()
  }

  // Update cached list with this pending item
  const cached = getStoredArray(CACHE_STORAGE_KEY)
  setStoredArray(CACHE_STORAGE_KEY, [syntheticTx, ...cached.slice(0, 149)])

  // Immediately deduct/add transaction amount in cached account balances & dashboard summary
  applyTransactionDeltaToLocalCache(cleanData, syntheticTx, 1)

  // Enqueue into unified ordered mutation queue so edits/deletes on this tempId resolve properly
  enqueueOfflineMutation({
    method: 'post',
    url: '/transactions',
    data: cleanData,
    entity: 'transaction',
    action: 'create',
    tempId,
    localRecord: syntheticTx
  })

  return syntheticTx
}

/**
 * Generic cache-aware GET wrapper
 */
export const fetchWithOfflineCache = async ({ cacheKey, apiCall, defaultValue = [] }) => {
  if (!isOnline()) {
    const cached = localStorage.getItem(cacheKey)
    const parsed = cached ? JSON.parse(cached) : defaultValue
    return {
      data: {
        success: true,
        offline: true,
        data: parsed
      }
    }
  }

  try {
    const response = await apiCall()
    if (response?.data?.data !== undefined) {
      setStoredObject(cacheKey, response.data.data)
    }
    return response
  } catch (error) {
    if (!error.response || !isOnline()) {
      const cached = localStorage.getItem(cacheKey)
      let parsed = defaultValue
      try {
        parsed = cached ? JSON.parse(cached) : defaultValue
      } catch (e) {}
      return {
        data: {
          success: true,
          offline: true,
          data: parsed
        }
      }
    }
    throw error
  }
}

let isSyncing = false

const resolveTempIdsInString = (str, idMap) => {
  if (typeof str !== 'string') return str
  let resolved = str
  for (const [tempId, realId] of Object.entries(idMap)) {
    if (resolved.includes(tempId)) {
      resolved = resolved.split(tempId).join(realId)
    }
  }
  return resolved
}

const resolveTempIdsInPayload = (obj, idMap) => {
  if (!obj || typeof obj !== 'object') return obj
  if (Array.isArray(obj)) return obj.map((v) => resolveTempIdsInPayload(v, idMap))
  const copy = {}
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string' && idMap[v]) {
      copy[k] = idMap[v]
    } else if (typeof v === 'object' && v !== null) {
      copy[k] = resolveTempIdsInPayload(v, idMap)
    } else {
      copy[k] = v
    }
  }
  return copy
}

/**
 * Process all queued offline transactions & mutations sequentially when online
 */
export const syncOfflineQueue = async (onProgress = null) => {
  if (isSyncing || !isOnline()) return { synced: 0, failed: 0, remaining: getOfflineQueue().length }

  const legacyQueue = getStoredArray(QUEUE_STORAGE_KEY)
  const mutationQueue = getStoredArray(MUTATION_QUEUE_KEY)
  const totalItems = legacyQueue.length + mutationQueue.length

  if (totalItems === 0) return { synced: 0, failed: 0, remaining: 0 }

  isSyncing = true
  let syncedCount = 0
  let failedCount = 0
  const remainingLegacy = []
  const remainingMutations = []
  const idMap = getStoredObject(TEMP_ID_MAP_KEY) || {}

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('xpenz-sync-started', { detail: { total: totalItems } }))
  }

  const processedLegacyIds = new Set(legacyQueue.map((q) => q.tempId))
  const processedMutationIds = new Set(mutationQueue.map((m) => m.id))

  // 1. Sync any legacy transaction items first
  for (let i = 0; i < legacyQueue.length; i++) {
    const item = legacyQueue[i]
    try {
      if (onProgress) onProgress(i + 1, totalItems)
      const payload = resolveTempIdsInPayload(item.data, idMap)
      const res = await API.post('/transactions', payload)
      const serverTx = res.data?.data || res.data
      const realId = serverTx?._id || serverTx?.id
      if (item.tempId && realId) {
        idMap[item.tempId] = realId
        setStoredObject(TEMP_ID_MAP_KEY, idMap)
      }

      const cached = getStoredArray(CACHE_STORAGE_KEY)
      setStoredArray(CACHE_STORAGE_KEY, cached.map((c) => ((c._id || c.id) === item.tempId ? serverTx : c)))
      syncedCount++
    } catch (err) {
      console.error(`Failed to sync legacy offline transaction ${item.tempId}:`, err)
      remainingLegacy.push(item)
      failedCount++
    }
  }
  const newLegacyAddedDuringSync = getStoredArray(QUEUE_STORAGE_KEY).filter((q) => !processedLegacyIds.has(q.tempId))
  const finalLegacy = [...remainingLegacy, ...newLegacyAddedDuringSync]
  setStoredArray(QUEUE_STORAGE_KEY, finalLegacy)

  // 2. Sync ordered offline mutations (transactions, accounts, budget, loans, subscriptions, investments, insurances)
  for (let i = 0; i < mutationQueue.length; i++) {
    const mut = mutationQueue[i]
    try {
      if (onProgress) onProgress(legacyQueue.length + i + 1, totalItems)

      const resolvedUrl = resolveTempIdsInString(mut.url, idMap)
      const resolvedData = resolveTempIdsInPayload(mut.data, idMap)

      let res
      if (mut.method === 'post') {
        res = await API.post(resolvedUrl, resolvedData)
      } else if (mut.method === 'put') {
        res = await API.put(resolvedUrl, resolvedData)
      } else if (mut.method === 'patch') {
        res = await API.patch(resolvedUrl, resolvedData)
      } else if (mut.method === 'delete') {
        res = await API.delete(resolvedUrl)
      }

      const returnedDoc = res?.data?.data
      const realId = returnedDoc?._id || returnedDoc?.id
      if (mut.tempId && realId) {
        idMap[mut.tempId] = realId
        setStoredObject(TEMP_ID_MAP_KEY, idMap)
      }

      if (mut.entity === 'transaction' && mut.action === 'create' && returnedDoc) {
        const cached = getStoredArray(CACHE_STORAGE_KEY)
        setStoredArray(CACHE_STORAGE_KEY, cached.map((c) => ((c._id || c.id) === mut.tempId ? returnedDoc : c)))
      }

      syncedCount++
    } catch (err) {
      console.error(`Failed to sync offline mutation (${mut.entity} ${mut.method} ${mut.url}):`, err)
      remainingMutations.push(mut)
      failedCount++
    }
  }

  // Preserve any new offline mutations created concurrently while the loop was running
  const newMutationsAddedDuringSync = getStoredArray(MUTATION_QUEUE_KEY).filter((m) => !processedMutationIds.has(m.id))
  const finalMutations = [...remainingMutations, ...newMutationsAddedDuringSync]
  setStoredArray(MUTATION_QUEUE_KEY, finalMutations)

  if (finalLegacy.length === 0 && finalMutations.length === 0) {
    try { localStorage.removeItem(TEMP_ID_MAP_KEY) } catch (e) {}
  }

  isSyncing = false

  const remainingTotal = finalLegacy.length + finalMutations.length

  // If new items arrived during sync and network is alive, immediately flush them too
  if (newLegacyAddedDuringSync.length + newMutationsAddedDuringSync.length > 0 && failedCount === 0 && isOnline()) {
    setTimeout(() => syncOfflineQueue(), 50)
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('xpenz-offline-synced', {
        detail: {
          synced: syncedCount,
          failed: failedCount,
          remaining: remainingTotal
        }
      })
    )
    emitQueueUpdated()
  }

  return { synced: syncedCount, failed: failedCount, remaining: remainingTotal }
}

/**
 * Initialize fully automatic sync listeners
 */
export const initOfflineSyncListener = () => {
  if (typeof window === 'undefined') return

  const triggerAutoSync = () => {
    if (isOnline() && getOfflineQueue().length > 0) {
      syncOfflineQueue()
    }
  }

  window.addEventListener('online', () => {
    console.log('[OfflineSync] Connection restored. Automatically syncing pending changes...')
    markNetworkOnline()
    window.dispatchEvent(new CustomEvent('xpenz-connection-restored'))
    triggerAutoSync()
  })

  window.addEventListener('offline', () => {
    console.log('[OfflineSync] App is offline. Offline queue active.')
    window.dispatchEvent(new CustomEvent('xpenz-connection-lost'))
  })

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      triggerAutoSync()
    }
  })

  setInterval(() => {
    triggerAutoSync()
  }, 10000)

  if (isOnline()) {
    setTimeout(() => {
      triggerAutoSync()
    }, 1500)
  }
}
