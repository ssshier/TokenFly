# TokenFly Android Release R8 / ProGuard rules

# Preserve line numbers for crash diagnostics without exposing local variable names.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

# WebRTC native JNI bindings and @CalledByNative callbacks
-keep class org.webrtc.** { *; }
-keep interface org.webrtc.** { *; }
-keep class org.jni_zero.** { *; }
-keep interface org.jni_zero.** { *; }
-keepclassmembers class * {
    @org.jni_zero.CalledByNative <methods>;
    @org.jni_zero.AccessedByNative <fields>;
}
-dontwarn org.webrtc.**
-dontwarn org.jni_zero.**

# Noise Protocol Framework (noise-java uses reflection/Crypto primitives internally)
-keep class com.southernstorm.noise.** { *; }
-keep class org.signal.forks.noise.** { *; }
-dontwarn com.southernstorm.noise.**
-dontwarn org.signal.forks.noise.**

# OkHttp / Okio optional JVM-only integrations
-dontwarn okhttp3.**
-dontwarn okio.**
-dontwarn org.conscrypt.**
-dontwarn org.bouncycastle.**
-dontwarn org.openjsse.**

# CameraX, ZXing, and bundled ML Kit barcode scanning
-keep class androidx.camera.** { *; }
-keep class com.google.zxing.** { *; }
-keep class com.google.mlkit.** { *; }
-dontwarn com.google.mlkit.**
-dontwarn com.google.android.gms.**

# Kotlin coroutines & Compose runtime
-keepnames class kotlinx.coroutines.internal.MainDispatcherFactory {}
-keepnames class kotlinx.coroutines.CoroutineExceptionHandler {}
-dontwarn kotlinx.coroutines.**
