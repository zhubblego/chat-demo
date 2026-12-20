plugins {
    id("com.android.application")
}

android {
    namespace = "com.chatdemo.app"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.chatdemo.app"
        minSdk = 26
        targetSdk = 34
        versionCode = 20
        versionName = "0.3.1"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
