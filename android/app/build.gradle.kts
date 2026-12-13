import groovy.json.JsonSlurper
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

val packageJson = providers.fileContents(rootProject.layout.projectDirectory.file("../package.json")).asText
val tokenFlyVersion = (JsonSlurper().parseText(packageJson.get()) as Map<*, *>)["version"] as String
val derivedVersionCode = run {
    val envCode = providers.environmentVariable("TOKENFLY_ANDROID_VERSION_CODE").orNull?.trim()?.toIntOrNull()
    if (envCode != null && envCode > 0) {
        envCode
    } else {
        val parts = tokenFlyVersion.substringBefore('-').split('.').map { it.toIntOrNull() ?: 0 }
        val major = parts.getOrElse(0) { 0 }
        val minor = parts.getOrElse(1) { 0 }
        val patch = parts.getOrElse(2) { 0 }
        maxOf(1, major * 10000 + minor * 100 + patch)
    }
}

android {
    namespace = "com.tokenfly.app"
    compileSdk = 37
    defaultConfig {
        applicationId = "com.tokenfly.app"
        minSdk = 26
        targetSdk = 35
        versionCode = derivedVersionCode
        versionName = tokenFlyVersion
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    signingConfigs {
        val releaseStorePath = providers.environmentVariable("TOKENFLY_RELEASE_STORE_FILE").orNull
        if (!releaseStorePath.isNullOrBlank()) {
            create("release") {
                storeFile = file(releaseStorePath)
                storePassword = providers.environmentVariable("TOKENFLY_RELEASE_STORE_PASSWORD").orNull
                keyAlias = providers.environmentVariable("TOKENFLY_RELEASE_KEY_ALIAS").orNull
                keyPassword = providers.environmentVariable("TOKENFLY_RELEASE_KEY_PASSWORD").orNull
            }
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }
    lint {
        checkReleaseBuilds = true
        abortOnError = true
        lintConfig = file("lint.xml")
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2026.09.00"))
    implementation("androidx.activity:activity-compose:1.13.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.10.0")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.10.0")
    // Apache-2.0 Compose Multiplatform Markdown renderer.
    implementation("com.mikepenz:multiplatform-markdown-renderer:0.46.0")
    implementation("com.mikepenz:multiplatform-markdown-renderer-m3:0.46.0")
    // MIT-licensed Noise Protocol Framework implementation (Noise_XX_25519_ChaChaPoly_SHA256).
    implementation("org.signal.forks:noise-java:0.1.1")
    // Apache-2.0 HTTP + RFC 6455 WebSocket client for authenticated relay connections.
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    // Native WebRTC DataChannel; signaling and application payloads remain end-to-end encrypted.
    implementation("io.github.webrtc-sdk:android:150.7871.10")
    // Apache-2.0 CameraX + ZXing pure-Java QR decoder (no Google Play Services required).
    val cameraXVersion = "1.6.2"
    implementation("androidx.camera:camera-core:$cameraXVersion")
    implementation("androidx.camera:camera-camera2:$cameraXVersion")
    implementation("androidx.camera:camera-lifecycle:$cameraXVersion")
    implementation("androidx.camera:camera-view:$cameraXVersion")
    implementation("com.google.zxing:core:3.5.3")
    // Bundled offline ML Kit barcode scanner (no Google Play Services dependency).
    implementation("com.google.mlkit:barcode-scanning:17.3.0")
    // Align coroutines & concurrent-futures with AndroidX Test / Compose test classpaths.
    implementation(platform("org.jetbrains.kotlinx:kotlinx-coroutines-bom:1.11.0"))
    implementation("androidx.concurrent:concurrent-futures-ktx:1.2.0")
    debugImplementation("androidx.compose.ui:ui-tooling")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
    androidTestImplementation(platform("androidx.compose:compose-bom:2026.09.00"))
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.7.0")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
}
