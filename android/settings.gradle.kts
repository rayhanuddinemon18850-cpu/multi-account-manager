pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
        // Mozilla's Maven repository hosts GeckoView.
        maven { url = uri("https://maven.mozilla.org/maven2/") }
    }
}
rootProject.name = "MultiAccountManager"
include(":app")
