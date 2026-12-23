import API from './api'
import {
  isOnline,
  fetchWithOfflineCache,
  getCachedAccounts,
  syncAccountsIntoSummaryCache,
  enqueueOfflineMutation
} from './offlineSyncService'

const ACCOUNTS_KEY = 'xpenz_cached_accounts'

export const getAccounts = () =>
  fetchWithOfflineCache({
    cacheKey: ACCOUNTS_KEY,
    apiCall: () => API.get('/accounts'),
    defaultValue: []
  })

const offlineAddBankAccount = (data) => {
  const tempId = `offline_acc_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`
  const newAcc = {
    _id: tempId,
    id: tempId,
    type: 'bank',
    name: data.name,
    balance: Number(data.balance) || 0,
    isOfflinePending: true
  }
  const updated = [...getCachedAccounts(), newAcc]
  syncAccountsIntoSummaryCache(updated)

  enqueueOfflineMutation({
    method: 'post',
    url: '/accounts/bank',
    data,
    entity: 'account',
    action: 'create',
    tempId,
    localRecord: newAcc
  })

  return {
    data: {
      success: true,
      offline: true,
      data: newAcc,
      message: 'Bank account added offline. Will sync once connected.'
    }
  }
}

const offlineUpdateAccount = (id, data) => {
  const updated = getCachedAccounts().map((a) =>
    String(a._id || a.id) === String(id)
      ? {
          ...a,
          ...(data.name !== undefined ? { name: data.name } : {}),
          ...(data.balance !== undefined ? { balance: Number(data.balance) || 0 } : {}),
          isOfflinePending: true
        }
      : a
  )
  syncAccountsIntoSummaryCache(updated)
  const localRecord = updated.find((a) => String(a._id || a.id) === String(id)) || { _id: id, ...data }

  enqueueOfflineMutation({
    method: 'put',
    url: `/accounts/${id}`,
    data,
    entity: 'account',
    action: 'update',
    targetId: id,
    localRecord
  })

  return {
    data: {
      success: true,
      offline: true,
      data: localRecord,
      message: 'Account updated offline. Will sync once connected.'
    }
  }
}

const offlineDeleteBankAccount = (id) => {
  const updated = getCachedAccounts().filter((a) => String(a._id || a.id) !== String(id))
  syncAccountsIntoSummaryCache(updated)

  enqueueOfflineMutation({
    method: 'delete',
    url: `/accounts/${id}`,
    entity: 'account',
    action: 'delete',
    targetId: id
  })

  return {
    data: {
      success: true,
      offline: true,
      message: 'Account deleted offline. Will sync once connected.'
    }
  }
}

export const addBankAccount = async (data) => {
  if (!isOnline()) return offlineAddBankAccount(data)
  try {
    return await API.post('/accounts/bank', data)
  } catch (err) {
    if (!err.response || !isOnline()) return offlineAddBankAccount(data)
    throw err
  }
}

export const updateAccount = async (id, data) => {
  if (!isOnline()) return offlineUpdateAccount(id, data)
  try {
    return await API.put(`/accounts/${id}`, data)
  } catch (err) {
    if (!err.response || !isOnline()) return offlineUpdateAccount(id, data)
    throw err
  }
}

export const deleteBankAccount = async (id) => {
  if (!isOnline()) return offlineDeleteBankAccount(id)
  try {
    return await API.delete(`/accounts/${id}`)
  } catch (err) {
    if (!err.response || !isOnline()) return offlineDeleteBankAccount(id)
    throw err
  }
}
