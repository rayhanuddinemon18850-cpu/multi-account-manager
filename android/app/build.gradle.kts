plugins {
    id("com.android.application")
}

// GeckoView stable, verified against Mozilla's Maven repository
// (https://maven.mozilla.org/maven2/) on 2026-12-26: artifact
// org.mozilla.geckoview:geckoview-arm64-v8a, version 159.0.20261102144711.
// GeckoView ships one AAR per CPU architecture, so each architecture gets
// its own product flavor (the pattern Mozilla documents for GeckoView).
val geckoviewVersion = "159.0.20261102144711"

android {
    namespace = "com.multiaccountmanager.app"
    compileSdk {
        version = release(37) {
            minorApiLevel = 2
        }
    }

    defaultConfig {
        applicationId = "com.multiaccountmanager.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 120
        versionName = "1.1.10"
    }

    flavorDimensions += "abi"
    productFlavors {
        create("arm64") {
            dimension = "abi"
            ndk { abiFilters += "arm64-v8a" }
        }
        create("arm") {
            dimension = "abi"
            ndk { abiFilters += "armeabi-v7a" }
        }
        create("x86_64") {
            dimension = "abi"
            ndk { abiFilters += "x86_64" }
        }
    }

    buildTypes {
        release {
            // App code is tiny next to GeckoView; minify/shrink still on.
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    packaging {
        jniLibs {
            // Store native libs compressed in the APK (smaller download).
            useLegacyPackaging = false
        }
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

dependencies {
    // FileProvider, used to hand a downloaded update APK to the installer.
    implementation("androidx.core:core:1.13.1")
    "arm64Implementation"("org.mozilla.geckoview:geckoview-arm64-v8a:$geckoviewVersion")
    "armImplementation"("org.mozilla.geckoview:geckoview-armeabi-v7a:$geckoviewVersion")
    "x86_64Implementation"("org.mozilla.geckoview:geckoview-x86_64:$geckoviewVersion")
}
