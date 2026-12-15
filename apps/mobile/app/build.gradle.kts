import groovy.json.JsonSlurper

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

@Suppress("UNCHECKED_CAST")
val versionMeta: Map<String, Any> = rootProject.file("version.json").let { file ->
    if (file.exists()) JsonSlurper().parse(file) as Map<String, Any> else emptyMap()
}
val resolvedVersionCode = (project.findProperty("versionCode")?.toString()?.toIntOrNull())
    ?: (System.getenv("ANDROID_VERSION_CODE")?.toIntOrNull())
    ?: ((versionMeta["versionCode"] as? Number)?.toInt())
    ?: 3
val resolvedVersionName = (project.findProperty("versionName")?.toString()?.takeIf { it.isNotBlank() })
    ?: (System.getenv("ANDROID_VERSION_NAME")?.takeIf { it.isNotBlank() })
    ?: (versionMeta["versionName"]?.toString()?.takeIf { it.isNotBlank() })
    ?: "0.3.0"

android {
    namespace = "lab.home.mealplan"
    compileSdk = 35

    defaultConfig {
        applicationId = "lab.home.mealplan"
        minSdk = 26
        targetSdk = 35
        versionCode = resolvedVersionCode
        versionName = resolvedVersionName
    }

    buildFeatures {
        buildConfig = true
    }

    signingConfigs {
        val ciKeystorePath = System.getenv("ANDROID_KEYSTORE_PATH")?.trim().orEmpty()
        val ciStorePass = System.getenv("ANDROID_KEYSTORE_PASSWORD")?.trim().orEmpty()
        val ciKeyAlias = System.getenv("ANDROID_KEY_ALIAS")?.trim().orEmpty().ifEmpty { "mealplan" }
        val ciKeyPass = System.getenv("ANDROID_KEY_PASSWORD")?.trim().orEmpty().ifEmpty { ciStorePass }

        if (ciKeystorePath.isNotEmpty() && ciStorePass.isNotEmpty() && file(ciKeystorePath).exists()) {
            create("homelabRelease") {
                storeFile = file(ciKeystorePath)
                storePassword = ciStorePass
                keyAlias = ciKeyAlias
                keyPassword = ciKeyPass
            }
        }

        val devKsFile = rootProject.file("meal-plan-dev.keystore")
        if (devKsFile.exists()) {
            create("devStable") {
                storeFile = devKsFile
                storePassword = "mealplan-dev-keystore"
                keyAlias = "mealplan"
                keyPassword = "mealplan-dev-keystore"
            }
        }
    }

    buildTypes {
        debug {
            val chosen = signingConfigs.findByName("homelabRelease")
                ?: signingConfigs.findByName("devStable")
            if (chosen != null) signingConfig = chosen
            applicationIdSuffix = ""
            isDebuggable = true
        }
        release {
            val chosen = signingConfigs.findByName("homelabRelease")
                ?: signingConfigs.findByName("devStable")
            if (chosen != null) signingConfig = chosen
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.10.0")
    implementation("androidx.swiperefreshlayout:swiperefreshlayout:1.1.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
}
