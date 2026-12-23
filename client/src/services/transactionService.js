import API from './api'
import {
  isOnline,
  enqueueOfflineTransaction,
  enqueueOfflineMutation,
  cacheTransactions,
  getCachedTransactions,
  applyTransactionDeltaToLocalCache,
  getStoredArray,
  setStoredArray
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
  if (!isOnline()) {
    const offlineTx = enqueueOfflineTransaction(data)
    return {
      data: {
        success: true,
        offline: true,
        data: offlineTx,
        message: 'Saved offline. It will automatically sync to your cloud account once reconnected.'
      }
    }
  }

  try {
    const response = await API.post('/transactions', data)
    return response
  } catch (error) {
    if (!error.response || !isOnline()) {
      const offlineTx = enqueueOfflineTransaction(data)
      return {
        data: {
          success: true,
          offline: true,
          data: offlineTx,
          message: 'Network issue detected. Saved offline and queued for auto-sync.'
        }
      }
    }
    throw error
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

  enqueueOfflineMutation({
    method: 'delete',
    url: `/transactions/${id}`,
    entity: 'transaction',
    action: 'delete',
    targetId: id
  })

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
