import { createContext, useContext, useState, useEffect, useRef } from 'react'
import { Capacitor } from '@capacitor/core'
import { LocalNotifications } from '@capacitor/local-notifications'
import {
  getVapidPublicKey,
  subscribeToPush,
  unsubscribeFromPush,
  sendTestPush,
  sendTestDailyBudgetPush,
  checkReminders
} from '../services/notificationService'

const NotificationContext = createContext()

// Helper to convert VAPID base64 string to Uint8Array for PushManager
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const rawData = window.atob(base64)
  const outputArray = new Uint8Array(rawData.length)
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i)
  }
  return outputArray
}

export function NotificationProvider({ children }) {
  const isNative = typeof window !== 'undefined' && Capacitor.isNativePlatform()

  const [popupEnabled, setPopupEnabledState] = useState(() => {
    const saved = localStorage.getItem('xpenz_popup_notifications')
    return saved === null ? true : saved === 'true'
  })

  const [popups, setPopups] = useState([])
  const [isPushSupported, setIsPushSupported] = useState(true)
  const [pushPermission, setPushPermission] = useState('default')
  const [isPushSubscribed, setIsPushSubscribed] = useState(false)
  const [pushLoading, setPushLoading] = useState(false)
  const seenIdsRef = useRef(new Set())

  // Ensure high-importance Android notification channel exists and auto-sync permissions
  useEffect(() => {
    if (isNative) {
      setIsPushSupported(true)
      LocalNotifications.createChannel({
        id: 'urxpenz_alerts',
        name: 'URxpenz Budget & Bill Alerts',
        description: 'Daily budget targets, EMI due dates, and recurring bill reminders',
        importance: 5,
        visibility: 1,
        vibration: true
      }).catch(() => {})

      LocalNotifications.checkPermissions()
        .then(async (perm) => {
          let display = perm.display
          if (display === 'prompt' && !localStorage.getItem('xpenz_native_prompted')) {
            localStorage.setItem('xpenz_native_prompted', 'true')
            try {
              const req = await LocalNotifications.requestPermissions()
              display = req.display
            } catch (e) {}
          }
          setPushPermission(display)
          const isGranted = display === 'granted'
          const savedPref = localStorage.getItem('xpenz_native_push_enabled') !== 'false'
          setIsPushSubscribed(isGranted && savedPref)
          if (isGranted && savedPref) {
            const savedAlertTime = localStorage.getItem('xpenz_daily_alert_time') || '20:00'
            scheduleDailyBudgetLocal(savedAlertTime, 0)
          }
        })
        .catch(() => {
          const saved = localStorage.getItem('xpenz_native_push_enabled') === 'true'
          setIsPushSubscribed(saved)
        })
      return
    }

    const supported = typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
    setIsPushSupported(supported)

    if (supported) {
      setPushPermission(Notification.permission)
      checkExistingPushSubscription()
    }
  }, [isNative])

  // Check if browser is already subscribed to push
  const checkExistingPushSubscription = async () => {
    try {
      if (!('serviceWorker' in navigator)) return
      const registration = await navigator.serviceWorker.ready
      const subscription = await registration.pushManager.getSubscription()
      setIsPushSubscribed(!!subscription)
    } catch (err) {
      console.warn('[Push] Error checking subscription:', err)
    }
  }

  const setPopupEnabled = (enabled) => {
    setPopupEnabledState(enabled)
    localStorage.setItem('xpenz_popup_notifications', enabled ? 'true' : 'false')
  }

  const dismissPopup = (id) => {
    setPopups((prev) => prev.filter((p) => p.id !== id))
  }

  /**
   * Schedule recurring daily budget local notification for Android
   */
  const scheduleDailyBudgetLocal = async (alertTime = '20:00', dailyLimit = 0) => {
    if (!isNative) return
    try {
      const perm = await LocalNotifications.checkPermissions()
      if (perm.display !== 'granted') return

      if (alertTime) {
        localStorage.setItem('xpenz_daily_alert_time', alertTime)
      }

      const [h, m] = (alertTime || '20:00').split(':').map(Number)
      const hour = isNaN(h) ? 20 : h
      const minute = isNaN(m) ? 0 : m

      await LocalNotifications.cancel({ notifications: [{ id: 2001 }] }).catch(() => {})

      await LocalNotifications.schedule({
        notifications: [
          {
            id: 2001,
            channelId: 'urxpenz_alerts',
            title: 'Daily Budget Alert 📊',
            body: dailyLimit > 0
              ? `Daily Budget Reminder: Check today's spending against your ₹${Number(dailyLimit).toLocaleString('en-IN')} target.`
              : `Daily Budget Reminder: Tap to review today's expenses and budget on URxpenz.`,
            schedule: {
              on: { hour, minute },
              every: 'day',
              allowWhileIdle: true
            }
          }
        ]
      })
    } catch (err) {
      console.warn('[NotificationContext] Failed to schedule daily budget local notification:', err)
    }
  }

  /**
   * Schedule native Android OS notifications for upcoming EMIs, SIPs, Insurance & Subscriptions
   * so reminders fire reliably outside the app even when closed or offline.
   */
  const syncUpcomingLocalReminders = async ({ upcomingPayments = [], dailyBudget = 0 } = {}) => {
    if (!isNative) return
    try {
      const perm = await LocalNotifications.checkPermissions()
      if (perm.display !== 'granted') return
      if (localStorage.getItem('xpenz_native_push_enabled') === 'false') return

      const savedAlertTime = localStorage.getItem('xpenz_daily_alert_time') || '20:00'
      await scheduleDailyBudgetLocal(savedAlertTime, dailyBudget)

      // Clear previously scheduled due-date notification IDs (3000-3049)
      const cancelList = Array.from({ length: 50 }, (_, idx) => ({ id: 3000 + idx }))
      await LocalNotifications.cancel({ notifications: cancelList }).catch(() => {})

      const now = Date.now()
      const horizonMs = 14 * 24 * 60 * 60 * 1000
      const toSchedule = []
      let nextId = 3000

      for (const item of upcomingPayments) {
        if (!item?.dueDate || nextId >= 3048) break
        const due = new Date(item.dueDate)
        if (isNaN(due.getTime())) continue

        // Morning of due date (09:00 AM local)
        const dueMorning = new Date(due.getFullYear(), due.getMonth(), due.getDate(), 9, 0, 0)
        // 1 day before due date (09:00 AM local)
        const dayBefore = new Date(dueMorning.getTime() - 24 * 60 * 60 * 1000)
        const amtText = item.amount ? ` (₹${Number(item.amount).toLocaleString('en-IN')})` : ''

        if (dayBefore.getTime() > now && dayBefore.getTime() - now <= horizonMs) {
          toSchedule.push({
            id: nextId++,
            channelId: 'urxpenz_alerts',
            title: `Upcoming Payment Tomorrow ⏰`,
            body: `${item.title}${amtText} is due tomorrow.`,
            schedule: { at: dayBefore, allowWhileIdle: true }
          })
        }

        if (dueMorning.getTime() > now && dueMorning.getTime() - now <= horizonMs && nextId < 3050) {
          toSchedule.push({
            id: nextId++,
            channelId: 'urxpenz_alerts',
            title: `Payment Due Today 🔔`,
            body: `${item.title}${amtText} is due today. Tap to log or review.`,
            schedule: { at: dueMorning, allowWhileIdle: true }
          })
        }
      }

      if (toSchedule.length > 0) {
        await LocalNotifications.schedule({ notifications: toSchedule })
      }
    } catch (err) {
      console.warn('[NotificationContext] Failed to sync upcoming local reminders:', err)
    }
  }

  /**
   * Dispatch an immediate test push for daily budget
   */
  const triggerTestDailyBudgetPush = async (budgetInfo = null) => {
    setPushLoading(true)
    try {
      const limit = budgetInfo?.dailyBudget || 1000
      const spent = budgetInfo?.todaySpent || 650
      const saved = Math.max(0, limit - spent)
      const title = 'Daily Budget Summary 🎯'
      const body = `Test Alert: Today's budget was ₹${Number(limit).toLocaleString('en-IN')}, and you spent ₹${Number(spent).toLocaleString('en-IN')}. You saved ₹${Number(saved).toLocaleString('en-IN')} today! 🎉`

      if (isNative) {
        await LocalNotifications.schedule({
          notifications: [
            {
              id: 2002,
              title,
              body,
              schedule: { at: new Date(Date.now() + 300) }
            }
          ]
        })
        return { success: true, message: 'Daily budget test alert sent! Check your notification bar.' }
      }

      if ('serviceWorker' in navigator && 'Notification' in window && Notification.permission === 'granted') {
        const reg = await navigator.serviceWorker.ready
        if (reg && reg.showNotification) {
          reg.showNotification(title, {
            body,
            icon: '/pwa-192x192.png',
            badge: '/pwa-192x192.png',
            vibrate: [200, 100, 200],
            data: { url: '/budget' }
          }).catch(() => {})
        }
      }

      try {
        await sendTestDailyBudgetPush()
      } catch (e) {
        // ignore fallback
      }

      return { success: true, message: 'Daily budget test alert dispatched to your device!' }
    } catch (err) {
      console.error('[Trigger Test Budget Push Error]:', err)
      throw err
    } finally {
      setPushLoading(false)
    }
  }

  useEffect(() => {
    const handleDailyAlertTimeUpdated = (e) => {
      const { time, dailyLimit } = e.detail || {}
      scheduleDailyBudgetLocal(time, dailyLimit)
    }
    const handleSyncLocalReminders = (e) => {
      syncUpcomingLocalReminders(e.detail || {})
    }
    window.addEventListener('xpenz-daily-alert-time-updated', handleDailyAlertTimeUpdated)
    window.addEventListener('xpenz-sync-local-reminders', handleSyncLocalReminders)
    return () => {
      window.removeEventListener('xpenz-daily-alert-time-updated', handleDailyAlertTimeUpdated)
      window.removeEventListener('xpenz-sync-local-reminders', handleSyncLocalReminders)
    }
  }, [isNative])

  /**
   * Subscribe user device to OS-level Push / Local notifications
   */
  const enablePushNotifications = async () => {
    setPushLoading(true)
    try {
      if (isNative) {
        const permStatus = await LocalNotifications.requestPermissions()
        setPushPermission(permStatus.display)

        if (permStatus.display === 'granted') {
          setIsPushSubscribed(true)
          localStorage.setItem('xpenz_native_push_enabled', 'true')

          // Send an immediate test notification to confirm to the user
          scheduleDailyBudgetLocal('20:00', 0)
          await LocalNotifications.schedule({
            notifications: [
              {
                id: 1001,
                title: 'System Screen Notifications Active 🔔',
                body: 'You will receive reminders for daily budget limits, upcoming EMI dates, overdue payments, and bill reminders even when the app is completely closed.',
                schedule: { at: new Date(Date.now() + 500) }
              }
            ]
          })
          return true
        } else {
          throw new Error('Notification permission was not granted by your device. Please allow notifications for URxpenz in phone Settings.')
        }
      }

      if (!isPushSupported) {
        throw new Error('Push notifications are not supported by this browser.')
      }

      // 1. Request notification permission on web
      const permission = await Notification.requestPermission()
      setPushPermission(permission)

      if (permission !== 'granted') {
        throw new Error('Notification permission was not granted. Please allow notifications in your browser settings.')
      }

      // 2. Fetch server VAPID public key with robust fallback
      const DEFAULT_VAPID_PUBLIC_KEY = 'BPHC8vieuheJ9exGTTlIxzzADsWEEfr_WivQERM5PD9jMLGdM05grEC9wjg4QWtu-pMreMUXZzPJ5WLD452VdT0'
      let publicKey = DEFAULT_VAPID_PUBLIC_KEY

      try {
        const keyRes = await getVapidPublicKey()
        if (keyRes.data && keyRes.data.publicKey) {
          publicKey = keyRes.data.publicKey
        }
      } catch (keyErr) {
        console.warn('[Push] Using fallback VAPID key due to server notice:', keyErr.message)
      }

      // 3. Register push subscription with browser service worker
      let registration = await navigator.serviceWorker.getRegistration()
      if (!registration) {
        registration = await navigator.serviceWorker.register('/sw.js')
      }
      registration = await navigator.serviceWorker.ready

      let subscription = await registration.pushManager.getSubscription()

      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey)
        })
      }

      // 4. Send subscription to server
      try {
        await subscribeToPush(subscription, navigator.userAgent)
      } catch (subErr) {
        console.warn('[Push] Server sync notice:', subErr.message)
      }

      setIsPushSubscribed(true)
      return subscription
    } catch (err) {
      console.error('[Push Subscription Error]:', err)
      throw err
    } finally {
      setPushLoading(false)
    }
  }

  /**
   * Unsubscribe from OS-level push notifications
   */
  const disablePushNotifications = async () => {
    setPushLoading(true)
    try {
      if (isNative) {
        setIsPushSubscribed(false)
        setPushPermission('denied')
        localStorage.setItem('xpenz_native_push_enabled', 'false')
        return
      }

      const registration = await navigator.serviceWorker.ready
      const subscription = await registration.pushManager.getSubscription()
      if (subscription) {
        try {
          await unsubscribeFromPush(subscription.endpoint)
        } catch (e) {
          // ignore
        }
        await subscription.unsubscribe()
      }
      setIsPushSubscribed(false)
    } catch (err) {
      console.error('[Push Unsubscribe Error]:', err)
      throw err
    } finally {
      setPushLoading(false)
    }
  }

  /**
   * Send a test push notification to verify OS-level notification pops up on screen
   */
  const triggerTestPush = async () => {
    setPushLoading(true)
    try {
      if (isNative) {
        await LocalNotifications.schedule({
          notifications: [
            {
              id: Math.floor(Date.now() % 100000),
              title: 'URxpenz EMI & Bill Alert ⏰',
              body: 'This is a test notification. Screen alerts for upcoming dues are active!',
              schedule: { at: new Date(Date.now() + 500) }
            }
          ]
        })
        return { success: true, message: 'Test notification sent! Check your phone notification tray.' }
      }

      // 1. Immediately trigger an OS-level notification via the service worker
      if ('serviceWorker' in navigator && 'Notification' in window && Notification.permission === 'granted') {
        try {
          const reg = await navigator.serviceWorker.ready
          if (reg && reg.showNotification) {
            reg.showNotification('URxpenz Desktop & Mobile Alert 🚀', {
              body: 'Native OS notifications are active! You will now receive loan due and EMI alerts even when the app is completely closed.',
              icon: '/pwa-192x192.png',
              badge: '/pwa-192x192.png',
              vibrate: [200, 100, 200],
              data: { url: '/dashboard' }
            }).catch(() => {})
          }
        } catch (swErr) {
          console.warn('[Push] ServiceWorker local notification notice:', swErr)
        }
      }

      // 2. Also dispatch from server Web Push
      let resData = { success: true, message: 'Test notification sent! Check your system screen or notification tray.' }
      try {
        const res = await sendTestPush()
        if (res && res.data) {
          resData = res.data
        }
      } catch (netErr) {
        console.warn('[Push] Remote test push notice:', netErr.message)
      }

      return resData
    } catch (err) {
      console.error('[Trigger Test Push Error]:', err)
      throw err
    } finally {
      setPushLoading(false)
    }
  }

  const triggerPopup = ({ id, title, message, time = 'Just now', type = 'info' }) => {
    if (!popupEnabled) return

    const popupId = id || `popup-${title}-${message}`
    
    // Deduplicate: prevent firing the exact same notification multiple times in one session
    if (seenIdsRef.current.has(popupId)) return
    seenIdsRef.current.add(popupId)

    // Keep max 2 visible floating banners inside app
    setPopups((prev) => {
      if (prev.some((p) => p.id === popupId)) return prev
      const updated = [...prev, { id: popupId, title, message, time, type }]
      return updated.slice(-2)
    })

      // If native Android, schedule local notification
    if (isNative && isPushSubscribed) {
      LocalNotifications.schedule({
        notifications: [
          {
            id: Math.floor(Date.now() % 100000),
            channelId: 'urxpenz_alerts',
            title: title || 'URxpenz Alert',
            body: message || '',
            schedule: { at: new Date(Date.now() + 100) }
          }
        ]
      }).catch(() => {})
    }

    // If ServiceWorker is ready and permission granted, also fire persistent notification on web
    if (!isNative && 'Notification' in window && Notification.permission === 'granted') {
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.ready.then((reg) => {
          reg.showNotification(title, {
            body: message,
            icon: '/pwa-192x192.png',
            badge: '/pwa-192x192.png',
            vibrate: [200, 100, 200]
          }).catch(() => {
            new Notification(title, { body: message, icon: '/pwa-192x192.png' })
          })
        }).catch(() => {
          new Notification(title, { body: message, icon: '/pwa-192x192.png' })
        })
      } else {
        new Notification(title, { body: message, icon: '/pwa-192x192.png' })
      }
    }

    // Auto dismiss after 5 seconds
    setTimeout(() => {
      dismissPopup(popupId)
    }, 5000)
  }

  return (
    <NotificationContext.Provider
      value={{
        popupEnabled,
        setPopupEnabled,
        popups,
        triggerPopup,
        dismissPopup,
        isPushSupported,
        pushPermission,
        isPushSubscribed,
        pushLoading,
        enablePushNotifications,
        disablePushNotifications,
        triggerTestPush,
        triggerTestDailyBudgetPush,
        scheduleDailyBudgetLocal,
        checkReminders
      }}
    >
      {children}
    </NotificationContext.Provider>
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export const useNotification = () => {
  const context = useContext(NotificationContext)
  if (!context) {
    throw new Error('useNotification must be used within a NotificationProvider')
  }
  return context
}

export default NotificationContext
