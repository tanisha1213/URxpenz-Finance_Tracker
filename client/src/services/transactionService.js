import API from './api'
import {
  isOnline,
  enqueueOfflineTransaction,
  enqueueOfflineMutation,
  cacheTransactions,
  getCachedTransactions,
  applyTransactionDeltaToLocalCache,
  getStoredArray,
  setStoredArray,
  syncOfflineQueue
} from './offlineSyncService'

const CACHE_KEY = 'xpenz_cached_transactions'

export const getTransactions = async (params) => {
  if (!isOnline()) {
    const cached = getCachedTransactions()
    return {
      data: {
        success: true,
        offline: true,
        data: cached,
        pagination: { page: 1, limit: 50, total: cached.length, pages: 1 }
      }
    }
  }

  try {
    const response = await API.get('/transactions', { params })
    if (response.data?.data) {
      cacheTransactions(response.data.data)
    }
    return response
  } catch (error) {
    if (!error.response || !isOnline()) {
      const cached = getCachedTransactions()
      return {
        data: {
          success: true,
          offline: true,
          data: cached,
          pagination: { page: 1, limit: 50, total: cached.length, pages: 1 }
        }
      }
    }
    throw error
  }
}

export const createTransaction = async (data) => {
  // Synchronous validation matching backend checks before local-first save
  if (!data?.type || !data?.title?.trim() || data?.amount === undefined || Number(data.amount) <= 0 || !data?.category?.trim()) {
    throw new Error('Please provide type, title, amount greater than zero and category')
  }
  if (data.type === 'transfer') {
    if (!data.accountId || !data.toAccountId || String(data.accountId) === String(data.toAccountId)) {
      throw new Error('Transfers require a source (From) and a different destination (To) account')
    }
  }

  // True 0ms local-first save: store & deduct/add balance immediately, then sync in background
  const offlineTx = enqueueOfflineTransaction(data)

  if (isOnline()) {
    setTimeout(() => {
      syncOfflineQueue().catch(() => {})
    }, 30)
  }

  return {
    data: {
      success: true,
      offline: true,
      data: offlineTx,
      message: isOnline()
        ? 'Transaction saved! Syncing to cloud in background.'
        : 'Saved offline. It will automatically sync once reconnected.'
    }
  }
}

const applyOfflineUpdateTransaction = (id, data) => {
  const cached = getStoredArray(CACHE_KEY)
  const existing = cached.find((t) => String(t._id || t.id) === String(id))
  if (existing) {
    applyTransactionDeltaToLocalCache(existing, null, -1)
  }
  const updatedTx = {
    ...(existing || { _id: id, id }),
    ...data,
    amount: data.amount !== undefined ? Number(data.amount) : (existing?.amount || 0),
    isOfflinePending: true
  }
  applyTransactionDeltaToLocalCache(updatedTx, updatedTx, 1)

  const nextList = existing
    ? cached.map((t) => (String(t._id || t.id) === String(id) ? updatedTx : t))
    : [updatedTx, ...cached]
  setStoredArray(CACHE_KEY, nextList)

  enqueueOfflineMutation({
    method: 'put',
    url: `/transactions/${id}`,
    data,
    entity: 'transaction',
    action: 'update',
    targetId: id,
    localRecord: updatedTx
  })

  return {
    data: {
      success: true,
      offline: true,
      data: updatedTx,
      message: 'Updated offline. Changes will sync when internet is available.'
    }
  }
}

const applyOfflineDeleteTransaction = (id) => {
  const cached = getStoredArray(CACHE_KEY)
  const existing = cached.find((t) => String(t._id || t.id) === String(id))
  if (existing) {
    applyTransactionDeltaToLocalCache(existing, existing, -1)
  }
  setStoredArray(CACHE_KEY, cached.filter((t) => String(t._id || t.id) !== String(id)))

  // If this item is still sitting unsynced in the mutation queue, drop its queued create/updates instead of sending a DELETE
  const mutQueue = getStoredArray('xpenz_offline_mutations')
  const hasPendingCreate = mutQueue.some((m) => m.tempId === id && m.action === 'create')
  if (hasPendingCreate) {
    const filtered = mutQueue.filter((m) => m.tempId !== id && m.targetId !== id)
    setStoredArray('xpenz_offline_mutations', filtered)
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('xpenz-offline-queue-updated', { detail: { count: filtered.length } }))
    }
  } else {
    enqueueOfflineMutation({
      method: 'delete',
      url: `/transactions/${id}`,
      entity: 'transaction',
      action: 'delete',
      targetId: id
    })
  }

  return {
    data: {
      success: true,
      offline: true,
      message: 'Deleted offline. Deletion will sync when internet is available.'
    }
  }
}

export const updateTransaction = async (id, data) => {
  if (!isOnline()) return applyOfflineUpdateTransaction(id, data)
  try {
    return await API.put(`/transactions/${id}`, data)
  } catch (error) {
    if (!error.response || !isOnline()) return applyOfflineUpdateTransaction(id, data)
    throw error
  }
}

export const deleteTransaction = async (id) => {
  if (!isOnline()) return applyOfflineDeleteTransaction(id)
  try {
    return await API.delete(`/transactions/${id}`)
  } catch (error) {
    if (!error.response || !isOnline()) return applyOfflineDeleteTransaction(id)
    throw error
  }
}
