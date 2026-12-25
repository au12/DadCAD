import groovy.json.JsonSlurper
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// One version for the server and the apps: package.json's, at the root of the repository. versionCode comes from it
// (major * 1,000,000 + minor * 1,000 + patch), so every release can update the one before it.
val appVersion = (JsonSlurper().parse(rootProject.file("../../package.json")) as Map<*, *>)["version"] as String
val appVersionCode = appVersion.substringBefore('-').split('.').map { it.toIntOrNull() ?: 0 }.let { it[0] * 1_000_000 + it[1] * 1_000 + it[2] }

// Release signing comes from the environment (GitHub Actions secrets in CI). Without it the release build is signed with
// the debug key, which can't update an installed copy.
val keystorePath: String? = System.getenv("ANDROID_KEYSTORE_PATH")
val hasReleaseKey = keystorePath != null && file(keystorePath).exists()

// The screens are the web app's own build (npm run build), taken in as assets: the pre-compressed copies and the service
// worker are for a web server and stay behind.
val webAssets = layout.buildDirectory.dir("webassets")
val copyWeb = tasks.register<Sync>("copyWeb") {
    val dist = rootProject.file("../../dist")
    doFirst { check(File(dist, "index.html").exists()) { "Build the web app first: npm ci && npm run build" } }
    from(dist) { exclude("**/*.br", "**/*.gz", "**/*.map", "sw.js", "workbox-*", "registerSW.js", "*.webmanifest"); into("web") }
    into(webAssets)
}

android {
    namespace = "com.au12.dadcad"
    compileSdk = 36
    defaultConfig {
        applicationId = "com.au12.dadcad"
        minSdk = 29
        targetSdk = 36
        versionCode = appVersionCode
        versionName = appVersion
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    sourceSets["main"].assets.srcDir(webAssets)
    signingConfigs {
        if (hasReleaseKey) create("release") {
            storeFile = file(keystorePath!!)
            storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
            keyAlias = System.getenv("ANDROID_KEY_ALIAS")
            keyPassword = System.getenv("ANDROID_KEY_PASSWORD") ?: System.getenv("ANDROID_KEYSTORE_PASSWORD")
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.getByName(if (hasReleaseKey) "release" else "debug")
        }
        debug { applicationIdSuffix = ".debug"; versionNameSuffix = "-debug" }
    }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    buildFeatures { buildConfig = true }
    // (compressed code: a third of the size to download, and it's only read once)
    packaging { dex { useLegacyPackaging = true }; resources.excludes += "/META-INF/{AL2.0,LGPL2.1}" }
    // (the kernel is read as it is, not unpacked into memory first: it's streamed to the page anyway)
    androidResources { noCompress += listOf("woff2") }
}
kotlin { compilerOptions { jvmTarget.set(JvmTarget.JVM_17) } }
tasks.named("preBuild") { dependsOn(copyWeb) }

dependencies {
    implementation("androidx.activity:activity-ktx:1.12.4")
    implementation("androidx.core:core-ktx:1.17.0")
    implementation("androidx.webkit:webkit:1.14.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20250517")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test:core:1.7.0")
}
