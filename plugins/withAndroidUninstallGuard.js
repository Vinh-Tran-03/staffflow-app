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
      fs.writeFileSync(path.join(javaDir, 'UninstallGuardModule.kt'), MODULE_KT, 'utf8');
      fs.writeFileSync(path.join(javaDir, 'UninstallGuardPackage.kt'), PACKAGE_KT, 'utf8');
      return modConfig;
    },
  ]);

  // 2. Register DeviceAdminReceiver in AndroidManifest.xml
  config = withAndroidManifest(config, (modConfig) => {
    const app = modConfig.modResults.manifest.application?.[0];
    if (app) {
      if (!app.receiver) app.receiver = [];
      const exists = app.receiver.some(
        (r) => r.$?.['android:name'] === '.StaffFlowDeviceAdminReceiver'
      );
      if (!exists) {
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
