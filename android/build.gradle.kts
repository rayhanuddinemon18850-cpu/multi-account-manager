// Top-level build file. Versions pinned for reproducibility; see README for
// how the GeckoView version was verified.
buildscript {
    dependencies {
        // AGP 9 built-in Kotlin defaults to KGP 2.2.10, but GeckoView 159
        // ships Kotlin 2.4 metadata, so pin KGP 2.4.20 on the classpath.
        classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.4.20")
    }
}
plugins {
    id("com.android.application") version "9.3.1" apply false
}
