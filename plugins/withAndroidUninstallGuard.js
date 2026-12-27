const fs = require('fs');
const path = require('path');
const {
  withAndroidManifest,
  withDangerousMod,
  withMainApplication,
} = require('@expo/config-plugins');

const PACKAGE_NAME = 'com.staffflow.app';

const DEVICE_ADMIN_XML = `<?xml version="1.0" encoding="utf-8"?>
<device-admin xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-policies />
</device-admin>
`;

const RECEIVER_KT = `package ${PACKAGE_NAME}

import android.app.admin.DeviceAdminReceiver
import android.content.Context
import android.content.Intent

class StaffFlowDeviceAdminReceiver : DeviceAdminReceiver() {
  override fun onDisableRequested(context: Context, intent: Intent): CharSequence {
    return "StaffFlow đang được khóa chống gỡ cài đặt. Nhân viên vui lòng gửi yêu cầu xóa app trong ứng dụng và chờ Quản lý duyệt!"
  }
}
`;

const BOOT_RECEIVER_KT = `package ${PACKAGE_NAME}

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class StaffFlowBootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action == Intent.ACTION_BOOT_COMPLETED ||
      intent.action == Intent.ACTION_MY_PACKAGE_REPLACED
    ) {
      StaffFlowBgPushService.startSafe(context)
    }
  }
}
`;

const BG_PUSH_SERVICE_KT = `package ${PACKAGE_NAME}

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

class StaffFlowBgPushService : Service() {

  private var scheduler: ScheduledExecutorService? = null

  companion object {
    const val PREFS = "staffflow_bg_push_prefs"
    const val KEY_PROJECT_ID = "project_id"
    const val KEY_USER_ID = "user_id"
    const val KEY_ROLE = "user_role"
    const val KEY_LAST_CHAT_PING = "last_chat_ping_id"
    const val KEY_LAST_SCHEDULE_BC = "last_schedule_bc_id"
    const val KEY_LAST_MGR_ACT = "last_mgr_act_id"

    const val CH_SERVICE = "staffflow_bg_service"
    const val CH_CHAT = "staffflow_chat_messages"
    const val CH_CALL = "staffflow_incoming_calls"
    const val CH_SCHEDULE = "staffflow_schedule_urgent"

    fun startSafe(context: Context) {
      try {
        val intent = Intent(context, StaffFlowBgPushService::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          context.startForegroundService(intent)
        } else {
          context.startService(intent)
        }
      } catch (_: Exception) {
        // Ignore on devices restricting background start
      }
    }
  }

  override fun onCreate() {
    super.onCreate()
    ensureChannels()
    val notif = NotificationCompat.Builder(this, CH_SERVICE)
      .setSmallIcon(applicationInfo.icon)
      .setContentTitle("StaffFlow đang trực nhận thông báo")
      .setContentText("Tự động báo tin nhắn, cuộc gọi & lịch làm việc")
      .setPriority(NotificationCompat.PRIORITY_MIN)
      .setOngoing(true)
      .setSilent(true)
      .setVisibility(NotificationCompat.VISIBILITY_SECRET)
      .build()

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startForeground(9001, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
    } else {
      startForeground(9001, notif)
    }

    scheduler = Executors.newSingleThreadScheduledExecutor()
    scheduler?.scheduleWithFixedDelay({ pollFirestoreSafe() }, 2, 5, TimeUnit.SECONDS)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    return START_STICKY
  }

  override fun onDestroy() {
    scheduler?.shutdownNow()
    scheduler = null
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  private fun ensureChannels() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

    val svcCh = NotificationChannel(
      CH_SERVICE,
      "Dịch vụ nền nhận thông báo StaffFlow",
      NotificationManager.IMPORTANCE_MIN
    ).apply {
      setShowBadge(false)
      setSound(null, null)
    }
    nm.createNotificationChannel(svcCh)

    val chatCh = NotificationChannel(
      CH_CHAT,
      "Tin nhắn trò chuyện (Nhóm & Riêng 1-1)",
      NotificationManager.IMPORTANCE_HIGH
    ).apply {
      enableVibration(true)
      vibrationPattern = longArrayOf(0, 220, 100, 220)
      lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
    }
    nm.createNotificationChannel(chatCh)

    val ringUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
    val callAudioAttr = AudioAttributes.Builder()
      .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
      .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
      .build()
    val callCh = NotificationChannel(
      CH_CALL,
      "Cuộc gọi đến thời gian thực",
      NotificationManager.IMPORTANCE_HIGH
    ).apply {
      enableVibration(true)
      vibrationPattern = longArrayOf(0, 600, 300, 600, 300, 600)
      setSound(ringUri, callAudioAttr)
      lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
    }
    nm.createNotificationChannel(callCh)

    val schedCh = NotificationChannel(
      CH_SCHEDULE,
      "Thông báo Lịch làm việc (Quan trọng)",
      NotificationManager.IMPORTANCE_HIGH
    ).apply {
      enableVibration(true)
      vibrationPattern = longArrayOf(0, 300, 150, 300)
      lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
    }
    nm.createNotificationChannel(schedCh)
  }

  private fun fetchFirestoreFields(projectId: String, docName: String): JSONObject? {
    val urlStr =
      "https://firestore.googleapis.com/v1/projects/$projectId/databases/(default)/documents/system_config/$docName"
    var conn: HttpURLConnection? = null
    return try {
      conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
        requestMethod = "GET"
        connectTimeout = 4000
        readTimeout = 4000
      }
      if (conn.responseCode != 200) return null
      val body = conn.inputStream.bufferedReader().use { it.readText() }
      JSONObject(body).optJSONObject("fields")
    } catch (_: Exception) {
      null
    } finally {
      conn?.disconnect()
    }
  }

  private fun strField(fields: JSONObject, key: String): String {
    return fields.optJSONObject(key)?.optString("stringValue", "") ?: ""
  }

  private fun boolField(fields: JSONObject, key: String, fallback: Boolean = false): Boolean {
    val obj = fields.optJSONObject(key) ?: return fallback
    return if (obj.has("booleanValue")) obj.optBoolean("booleanValue", fallback) else fallback
  }

  private fun showHeadsUpNotification(
    channelId: String,
    notifId: Int,
    title: String,
    body: String,
    isCall: Boolean
  ) {
    try {
      val launchIntent = packageManager.getLaunchIntentForPackage(packageName)?.apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
      }
      val pendingIntent = PendingIntent.getActivity(
        this,
        notifId,
        launchIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )

      val soundUri = if (isCall) {
        RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
      } else {
        RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
      }

      val builder = NotificationCompat.Builder(this, channelId)
        .setSmallIcon(applicationInfo.icon)
        .setContentTitle(title)
        .setContentText(body)
        .setStyle(NotificationCompat.BigTextStyle().bigText(body))
        .setPriority(NotificationCompat.PRIORITY_MAX)
        .setCategory(if (isCall) NotificationCompat.CATEGORY_CALL else NotificationCompat.CATEGORY_MESSAGE)
        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        .setSound(soundUri)
        .setVibrate(if (isCall) longArrayOf(0, 600, 300, 600, 300, 600) else longArrayOf(0, 220, 100, 220))
        .setAutoCancel(true)
        .setContentIntent(pendingIntent)

      if (isCall) {
        builder.setFullScreenIntent(pendingIntent, true)
      }

      val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      nm.notify(notifId, builder.build())
    } catch (_: Exception) {
      // Ignore if notification permission not granted
    }
  }

  private fun pollFirestoreSafe() {
    try {
      val prefs = getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      val projectId = prefs.getString(KEY_PROJECT_ID, "dtdmb1") ?: "dtdmb1"
      val myUserId = prefs.getString(KEY_USER_ID, "") ?: ""
      val myRole = prefs.getString(KEY_ROLE, "") ?: ""

      // 1. Check latest chat / direct message / voice or video call ping
      val cf = fetchFirestoreFields(projectId, "latest_chat_broadcast")
      if (cf != null) {
        val pingId = strField(cf, "pingId")
        val lastPing = prefs.getString(KEY_LAST_CHAT_PING, "") ?: ""
        if (pingId.isNotEmpty() && pingId != lastPing) {
          prefs.edit().putString(KEY_LAST_CHAT_PING, pingId).apply()
          // Skip firing on very first initialization when lastPing was empty
          if (lastPing.isNotEmpty()) {
            val senderId = strField(cf, "senderUserId")
            val isDirect = boolField(cf, "isDirect", false)
            val recipientId = strField(cf, "recipientUserId")
            val isCall = boolField(cf, "isCall", false)
            val targeted =
              (myUserId.isEmpty() || senderId != myUserId) &&
                (!isDirect || myUserId.isEmpty() || recipientId == myUserId)
            if (targeted) {
              val title = strField(cf, "title").ifEmpty {
                if (isCall) "Cuộc gọi đến • StaffFlow" else "Tin nhắn mới • StaffFlow"
              }
              val body = strField(cf, "body").ifEmpty { "Bạn có thông báo trò chuyện mới." }
              showHeadsUpNotification(
                if (isCall) CH_CALL else CH_CHAT,
                (System.currentTimeMillis() % 100000).toInt() + 10000,
                title,
                body,
                isCall
              )
            }
          }
        }
      }

      // 2. Check global schedule broadcast
      val sf = fetchFirestoreFields(projectId, "schedule_broadcast")
      if (sf != null) {
        val enabled = boolField(sf, "enabled", true)
        val bcId = strField(sf, "broadcastId")
        val lastBc = prefs.getString(KEY_LAST_SCHEDULE_BC, "") ?: ""
        if (bcId.isNotEmpty() && bcId != lastBc) {
          prefs.edit().putString(KEY_LAST_SCHEDULE_BC, bcId).apply()
          if (enabled && lastBc.isNotEmpty()) {
            val title = strField(sf, "title").ifEmpty { "StaffFlow – Lịch làm việc mới" }
            val body = strField(sf, "message").ifEmpty { "Quản lý vừa công bố lịch làm việc mới." }
            showHeadsUpNotification(
              CH_SCHEDULE,
              9002,
              title,
              body,
              false
            )
          }
        }
      }

      // 3. Check manager activity alerts when this device belongs to a Manager
      if (myRole == "manager") {
        val mf = fetchFirestoreFields(projectId, "manager_activity_broadcast")
        if (mf != null) {
          val actId = strField(mf, "activityId")
          val lastAct = prefs.getString(KEY_LAST_MGR_ACT, "") ?: ""
          if (actId.isNotEmpty() && actId != lastAct) {
            prefs.edit().putString(KEY_LAST_MGR_ACT, actId).apply()
            if (lastAct.isNotEmpty()) {
              val title = strField(mf, "title").ifEmpty { "Hoạt động nhân sự mới" }
              val body = strField(mf, "message")
              showHeadsUpNotification(
                CH_CHAT,
                (System.currentTimeMillis() % 100000).toInt() + 20000,
                title,
                body,
                false
              )
            }
          }
        }
      }
    } catch (_: Exception) {
      // Non-fatal network/offline skip
    }
  }
}
`;

const MODULE_KT = `package ${PACKAGE_NAME}

import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.media.Ringtone
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class UninstallGuardModule(private val reactCtx: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactCtx) {

  private var activeRingtone: Ringtone? = null

  override fun getName(): String = "UninstallGuard"

  private fun getAdminComponent(): ComponentName {
    return ComponentName(reactCtx, StaffFlowDeviceAdminReceiver::class.java)
  }

  private fun getDpm(): DevicePolicyManager {
    return reactCtx.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
  }

  @ReactMethod
  fun isAdminActive(promise: Promise) {
    try {
      promise.resolve(getDpm().isAdminActive(getAdminComponent()))
    } catch (e: Exception) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun requestActivateAdmin(promise: Promise) {
    try {
      val intent = Intent(DevicePolicyManager.ACTION_ADD_DEVICE_ADMIN).apply {
        putExtra(DevicePolicyManager.EXTRA_DEVICE_ADMIN, getAdminComponent())
        putExtra(
          DevicePolicyManager.EXTRA_ADD_EXPLANATION,
          "Bật bảo vệ chống gỡ cài đặt StaffFlow. Ứng dụng sẽ không thể bị xóa cho đến khi Quản lý duyệt yêu cầu xóa app."
        )
      }
      val activity = reactCtx.currentActivity
      if (activity != null) {
        activity.startActivityForResult(intent, 9012)
      } else {
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        reactCtx.startActivity(intent)
      }
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("E_ACTIVATE_ADMIN", e.message, e)
    }
  }

  @ReactMethod
  fun openAppSettings(promise: Promise) {
    try {
      val intent = Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
        data = Uri.parse("package:" + reactCtx.packageName)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      reactCtx.startActivity(intent)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun deactivateAdmin(promise: Promise) {
    try {
      val dpm = getDpm()
      val comp = getAdminComponent()
      if (dpm.isAdminActive(comp)) {
        dpm.removeActiveAdmin(comp)
      }
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("E_DEACTIVATE_ADMIN", e.message, e)
    }
  }

  @ReactMethod
  fun launchUninstall(promise: Promise) {
    try {
      val dpm = getDpm()
      val comp = getAdminComponent()
      if (dpm.isAdminActive(comp)) {
        dpm.removeActiveAdmin(comp)
      }
      val intent = Intent(Intent.ACTION_DELETE).apply {
        data = Uri.parse("package:" + reactCtx.packageName)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      reactCtx.startActivity(intent)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("E_LAUNCH_UNINSTALL", e.message, e)
    }
  }

  @ReactMethod
  fun startRingtone(promise: Promise) {
    try {
      activeRingtone?.stop()
      val uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
        ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
      val rt = RingtoneManager.getRingtone(reactCtx, uri)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        rt?.isLooping = true
      }
      rt?.play()
      activeRingtone = rt
      promise.resolve(true)
    } catch (e: Exception) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun stopRingtone(promise: Promise) {
    try {
      activeRingtone?.stop()
      activeRingtone = null
      promise.resolve(true)
    } catch (e: Exception) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun syncBgPushConfig(projectId: String, userId: String, role: String, promise: Promise) {
    try {
      val prefs = reactCtx.getSharedPreferences(StaffFlowBgPushService.PREFS, Context.MODE_PRIVATE)
      val ed = prefs.edit()
      if (projectId.isNotEmpty()) ed.putString(StaffFlowBgPushService.KEY_PROJECT_ID, projectId)
      if (userId.isNotEmpty()) ed.putString(StaffFlowBgPushService.KEY_USER_ID, userId)
      if (role.isNotEmpty()) ed.putString(StaffFlowBgPushService.KEY_ROLE, role)
      ed.apply()
      StaffFlowBgPushService.startSafe(reactCtx)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun startBgPushService(promise: Promise) {
    try {
      StaffFlowBgPushService.startSafe(reactCtx)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.resolve(false)
    }
  }
}
`;

const PACKAGE_KT = `package ${PACKAGE_NAME}

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class UninstallGuardPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
    return listOf(UninstallGuardModule(reactContext))
  }

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> {
    return emptyList()
  }
}
`;

function withAndroidUninstallGuard(config) {
  // 1. Write native Kotlin files & XML policy during prebuild
  config = withDangerousMod(config, [
    'android',
    async (modConfig) => {
      const androidRoot = modConfig.modRequest.platformProjectRoot;
      const javaDir = path.join(androidRoot, 'app', 'src', 'main', 'java', 'com', 'staffflow', 'app');
      const xmlDir = path.join(androidRoot, 'app', 'src', 'main', 'res', 'xml');

      fs.mkdirSync(javaDir, { recursive: true });
      fs.mkdirSync(xmlDir, { recursive: true });

      fs.writeFileSync(path.join(xmlDir, 'staffflow_device_admin.xml'), DEVICE_ADMIN_XML, 'utf8');
      fs.writeFileSync(path.join(javaDir, 'StaffFlowDeviceAdminReceiver.kt'), RECEIVER_KT, 'utf8');
      fs.writeFileSync(path.join(javaDir, 'StaffFlowBootReceiver.kt'), BOOT_RECEIVER_KT, 'utf8');
      fs.writeFileSync(path.join(javaDir, 'StaffFlowBgPushService.kt'), BG_PUSH_SERVICE_KT, 'utf8');
      fs.writeFileSync(path.join(javaDir, 'UninstallGuardModule.kt'), MODULE_KT, 'utf8');
      fs.writeFileSync(path.join(javaDir, 'UninstallGuardPackage.kt'), PACKAGE_KT, 'utf8');
      return modConfig;
    },
  ]);

  // 2. Register DeviceAdminReceiver, BootReceiver & BgPushService in AndroidManifest.xml
  config = withAndroidManifest(config, (modConfig) => {
    const app = modConfig.modResults.manifest.application?.[0];
    if (app) {
      if (!app.receiver) app.receiver = [];
      if (!app.service) app.service = [];

      if (!app.receiver.some((r) => r.$?.['android:name'] === '.StaffFlowDeviceAdminReceiver')) {
        app.receiver.push({
          $: {
            'android:name': '.StaffFlowDeviceAdminReceiver',
            'android:label': 'StaffFlow Bảo vệ chống gỡ app',
            'android:permission': 'android.permission.BIND_DEVICE_ADMIN',
            'android:exported': 'true',
          },
          'meta-data': [
            {
              $: {
                'android:name': 'android.app.device_admin',
                'android:resource': '@xml/staffflow_device_admin',
              },
            },
          ],
          'intent-filter': [
            {
              action: [
                {
                  $: {
                    'android:name': 'android.app.action.DEVICE_ADMIN_ENABLED',
                  },
                },
              ],
            },
          ],
        });
      }

      if (!app.receiver.some((r) => r.$?.['android:name'] === '.StaffFlowBootReceiver')) {
        app.receiver.push({
          $: {
            'android:name': '.StaffFlowBootReceiver',
            'android:exported': 'true',
          },
          'intent-filter': [
            {
              action: [
                { $: { 'android:name': 'android.intent.action.BOOT_COMPLETED' } },
                { $: { 'android:name': 'android.intent.action.MY_PACKAGE_REPLACED' } },
              ],
            },
          ],
        });
      }

      if (!app.service.some((s) => s.$?.['android:name'] === '.StaffFlowBgPushService')) {
        app.service.push({
          $: {
            'android:name': '.StaffFlowBgPushService',
            'android:exported': 'false',
            'android:foregroundServiceType': 'dataSync',
          },
        });
      }
    }
    return modConfig;
  });

  // 3. Register UninstallGuardPackage in MainApplication.kt
  config = withMainApplication(config, (modConfig) => {
    let contents = modConfig.modResults.contents;
    if (!contents.includes('UninstallGuardPackage()')) {
      contents = contents.replace(
        'PackageList(this).packages.apply {',
        'PackageList(this).packages.apply {\n          add(UninstallGuardPackage())'
      );
    }
    modConfig.modResults.contents = contents;
    return modConfig;
  });

  return config;
}

module.exports = withAndroidUninstallGuard;
