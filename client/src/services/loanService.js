import API from './api'
import {
  isOnline,
  fetchWithOfflineCache,
  getStoredArray,
  setStoredArray,
  enqueueOfflineMutation,
  applyTransactionDeltaToLocalCache
} from './offlineSyncService'

const LOANS_KEY = 'xpenz_cached_loans'

export const getLoans = () =>
  fetchWithOfflineCache({
    cacheKey: LOANS_KEY,
    apiCall: () => API.get('/loans'),
    defaultValue: []
  })

const offlineAddLoan = (data) => {
  const tempId = `offline_loan_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`
  const newLoan = {
    _id: tempId,
    id: tempId,
    ...data,
    remainingAmount: Number(data.totalAmount) || 0,
    installmentsPaid: 0,
    status: 'active',
    isOfflinePending: true
  }
  setStoredArray(LOANS_KEY, [newLoan, ...getStoredArray(LOANS_KEY)])

  if (data.accountId && Number(data.totalAmount) > 0) {
    applyTransactionDeltaToLocalCache({
      type: data.type === 'borrowed' ? 'income' : 'expense',
      amount: Number(data.totalAmount),
      accountId: data.accountId,
      transactionDate: data.startDate || new Date().toISOString()
    })
  }

  enqueueOfflineMutation({
    method: 'post',
    url: '/loans',
    data,
    entity: 'loan',
    action: 'create',
    tempId,
    localRecord: newLoan
  })

  return { data: { success: true, offline: true, data: newLoan } }
}

const offlineUpdateLoan = (id, data) => {
  const updated = getStoredArray(LOANS_KEY).map((l) =>
    String(l._id || l.id) === String(id) ? { ...l, ...data, isOfflinePending: true } : l
  )
  setStoredArray(LOANS_KEY, updated)
  const localRecord = updated.find((l) => String(l._id || l.id) === String(id)) || { _id: id, ...data }

  enqueueOfflineMutation({
    method: 'put',
    url: `/loans/${id}`,
    data,
    entity: 'loan',
    action: 'update',
    targetId: id,
    localRecord
  })

  return { data: { success: true, offline: true, data: localRecord } }
}

const offlineDeleteLoan = (id, deleteTransactions) => {
  setStoredArray(LOANS_KEY, getStoredArray(LOANS_KEY).filter((l) => String(l._id || l.id) !== String(id)))

  enqueueOfflineMutation({
    method: 'delete',
    url: `/loans/${id}?deleteTransactions=${deleteTransactions}`,
    entity: 'loan',
    action: 'delete',
    targetId: id
  })

  return { data: { success: true, offline: true } }
}

const offlinePayLoanDirect = (loanId, payload = {}) => {
  const list = getStoredArray(LOANS_KEY)
  const loan = list.find((l) => String(l._id || l.id) === String(loanId))
  const paidAmt = Number(payload.amount || loan?.emiAmount || 0)

  const updated = list.map((l) => {
    if (String(l._id || l.id) !== String(loanId)) return l
    const nextRemaining = Math.max(0, (Number(l.remainingAmount) || 0) - paidAmt)
    return {
      ...l,
      remainingAmount: nextRemaining,
      installmentsPaid: (l.installmentsPaid || 0) + 1,
      status: nextRemaining <= 0 ? 'completed' : l.status,
      isOfflinePending: true
    }
  })
  setStoredArray(LOANS_KEY, updated)

  if (paidAmt > 0 && loan) {
    applyTransactionDeltaToLocalCache({
      type: loan.type === 'borrowed' ? 'expense' : 'income',
      amount: paidAmt,
      accountId: payload.accountId || loan.paymentSourceId,
      transactionDate: new Date().toISOString()
    })
  }

  enqueueOfflineMutation({
    method: 'post',
    url: `/loans/${loanId}/pay-emi`,
    data: payload,
    entity: 'loan',
    action: 'pay',
    targetId: loanId
  })

  return { data: { success: true, offline: true } }
}

export const addLoan = async (data) => {
  if (!isOnline()) return offlineAddLoan(data)
  try {
    return await API.post('/loans', data)
  } catch (err) {
    if (!err.response || !isOnline()) return offlineAddLoan(data)
    throw err
  }
}

export const updateLoan = async (id, data) => {
  if (!isOnline()) return offlineUpdateLoan(id, data)
  try {
    return await API.put(`/loans/${id}`, data)
  } catch (err) {
    if (!err.response || !isOnline()) return offlineUpdateLoan(id, data)
    throw err
  }
}

export const deleteLoan = async (id, deleteTransactions = false) => {
  if (!isOnline()) return offlineDeleteLoan(id, deleteTransactions)
  try {
    return await API.delete(`/loans/${id}?deleteTransactions=${deleteTransactions}`)
  } catch (err) {
    if (!err.response || !isOnline()) return offlineDeleteLoan(id, deleteTransactions)
    throw err
  }
}

export const getLoanInstallments = (id) =>
  fetchWithOfflineCache({
    cacheKey: `xpenz_cached_loan_ins_${id}`,
    apiCall: () => API.get(`/loans/${id}/installments`),
    defaultValue: []
  })

export const payInstallment = async (installmentId) => {
  if (!isOnline()) {
    enqueueOfflineMutation({
      method: 'post',
      url: `/loans/installments/${installmentId}/pay`,
      entity: 'loan',
      action: 'pay',
      targetId: installmentId
    })
    return { data: { success: true, offline: true } }
  }
  try {
    return await API.post(`/loans/installments/${installmentId}/pay`)
  } catch (err) {
    if (!err.response || !isOnline()) {
      enqueueOfflineMutation({
        method: 'post',
        url: `/loans/installments/${installmentId}/pay`,
        entity: 'loan',
        action: 'pay',
        targetId: installmentId
      })
      return { data: { success: true, offline: true } }
    }
    throw err
  }
}

export const payLoanDirect = async (loanId, payload = {}) => {
  if (!isOnline()) return offlinePayLoanDirect(loanId, payload)
  try {
    return await API.post(`/loans/${loanId}/pay-emi`, payload)
  } catch (err) {
    if (!err.response || !isOnline()) return offlinePayLoanDirect(loanId, payload)
    throw err
  }
}
