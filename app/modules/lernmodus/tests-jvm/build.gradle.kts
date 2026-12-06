// Kotlin des Lern-Modus, das nur an java.* und NanoHTTPD hängt, ohne Android und Expo testen: make test-kotlin.
import org.gradle.api.tasks.testing.logging.TestExceptionFormat

plugins {
  kotlin("jvm") version "2.1.20" // wie React Native, react-native/gradle/libs.versions.toml
}

repositories { mavenCentral() }

dependencies {
  implementation("org.nanohttpd:nanohttpd:2.3.1")
  testImplementation(kotlin("test"))
}

sourceSets {
  main {
    kotlin.setSrcDirs(listOf("../android/src/main/java"))
    kotlin.include("**/Kopplung.kt", "**/Multipart.kt", "**/Server.kt")
  }
  test { kotlin.setSrcDirs(listOf("src")) }
}

kotlin { jvmToolchain(17) }

// Außerhalb des eingebundenen Projektordners: Die Docker-Dateifreigabe des Macs ist langsam.
layout.buildDirectory.set(file("/tmp/build"))

tasks.test {
  useJUnitPlatform()
  // make test-kotlin ruft gradle mit --quiet: Fehlschläge nur so mit Name und Grund
  testLogging.quiet {
    events("failed")
    exceptionFormat = TestExceptionFormat.FULL
  }
}
