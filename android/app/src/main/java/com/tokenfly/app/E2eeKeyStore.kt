package com.tokenfly.app

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.southernstorm.noise.protocol.Noise
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal class ClientE2eeIdentity(
    val clientId: String,
    val publicKey: ByteArray,
    val secretKey: ByteArray,
) {
    fun destroy() {
        secretKey.fill(0)
    }
}

internal data class PinnedDevice(
    val deviceId: String,
    val daemonPublicKey: ByteArray,
    val relayUrl: String,
    val relayId: String?,
    val roomId: String,
    val revocationEpoch: Long,
    val routingEndpointId: String? = null,
    val lanEndpoints: List<String> = emptyList(),
) {
    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is PinnedDevice) return false
        return deviceId == other.deviceId &&
            daemonPublicKey.contentEquals(other.daemonPublicKey) &&
            relayUrl == other.relayUrl &&
            relayId == other.relayId &&
            roomId == other.roomId &&
            revocationEpoch == other.revocationEpoch &&
            routingEndpointId == other.routingEndpointId &&
            lanEndpoints == other.lanEndpoints
    }

    override fun hashCode(): Int {
        var result = deviceId.hashCode()
        result = 31 * result + daemonPublicKey.contentHashCode()
        result = 31 * result + relayUrl.hashCode()
        result = 31 * result + (relayId?.hashCode() ?: 0)
        result = 31 * result + roomId.hashCode()
        result = 31 * result + revocationEpoch.hashCode()
        result = 31 * result + (routingEndpointId?.hashCode() ?: 0)
        result = 31 * result + lanEndpoints.hashCode()
        return result
    }
}

/**
 * Wraps the client's X25519 static secret key and pinned device records with an
 * AndroidKeyStore AES-256-GCM key and persists them in noBackupFilesDir.
 */
internal class E2eeKeyStore(
    private val storageDir: File,
    private val keystoreAlias: String = DEFAULT_ALIAS,
) {
    constructor(context: Context) : this(File(context.noBackupFilesDir, "tokenfly-e2ee"))

    init {
        require(keystoreAlias.matches(Regex("tokenfly\\.e2ee\\.[A-Za-z0-9._-]{1,100}")))
    }

    private val identityFile = File(storageDir, "client-identity.json")
    private val devicesFile = File(storageDir, "paired-devices.json")
    private val routingFile = File(storageDir, "routing-endpoint.json")
    private val random = SecureRandom()
    private val inviteRoutingIds = HashMap<String, String>()

    fun loadOrCreateRoutingEndpointId(): String = synchronized(lock) {
        storageDir.mkdirs()
        if (routingFile.exists()) {
            val id = JSONObject(routingFile.readText(Charsets.UTF_8)).getString("endpointId")
            require(id.matches(Regex("[0-9a-f]{32}"))) { "Invalid routing endpoint ID" }
            return id
        }
        val endpointId = ByteArray(16).also(random::nextBytes).relayHex()
        routingFile.writeText(JSONObject().put("endpointId", endpointId).toString(), Charsets.UTF_8)
        return endpointId
    }

    fun rotateRoutingEndpointId(): String = synchronized(lock) {
        storageDir.mkdirs()
        val endpointId = ByteArray(16).also(random::nextBytes).relayHex()
        routingFile.writeText(JSONObject().put("endpointId", endpointId).toString(), Charsets.UTF_8)
        return endpointId
    }

    fun peekOrCreateClientId(): String {
        val identity = loadOrCreateIdentity()
        return try {
            identity.clientId
        } finally {
            identity.destroy()
        }
    }

    /** Allocates a fresh routing endpoint ID per pairing invite (reused only on retries of the same invite). */
    fun routingEndpointIdForInvite(inviteId: String): String = synchronized(lock) {
        inviteRoutingIds.getOrPut(inviteId) {
            ByteArray(16).also(random::nextBytes).relayHex()
        }
    }

    fun rotateRoutingEndpointIdForInvite(inviteId: String): String = synchronized(lock) {
        val fresh = ByteArray(16).also(random::nextBytes).relayHex()
        inviteRoutingIds[inviteId] = fresh
        fresh
    }

    fun loadOrCreateIdentity(): ClientE2eeIdentity = synchronized(lock) {
        storageDir.mkdirs()
        if (identityFile.exists()) {
            val payload = JSONObject(identityFile.readText(Charsets.UTF_8))
            val clientId = payload.getString("clientId")
            require(clientId.matches(Regex("[0-9a-f]{32}"))) { "Invalid stored client ID" }
            val expectedPublic = Base64.decode(payload.getString("publicKey"), Base64.NO_WRAP)
            val wrapped = Base64.decode(payload.getString("wrappedSecret"), Base64.NO_WRAP)
            val secret = unwrap("identity:$clientId", wrapped)
            val dh = Noise.createDH("25519")
            try {
                dh.setPrivateKey(secret, 0)
                val derivedPublic = ByteArray(32)
                dh.getPublicKey(derivedPublic, 0)
                check(derivedPublic.contentEquals(expectedPublic)) { "Wrapped E2EE identity does not match public key" }
                return ClientE2eeIdentity(clientId, derivedPublic, secret)
            } finally {
                dh.destroy()
            }
        }

        val clientId = ByteArray(16).also(random::nextBytes).relayHex()
        val dh = Noise.createDH("25519")
        val publicKey = ByteArray(32)
        val secretKey = ByteArray(32)
        try {
            dh.generateKeyPair()
            dh.getPublicKey(publicKey, 0)
            dh.getPrivateKey(secretKey, 0)
        } finally {
            dh.destroy()
        }
        val wrapped = wrap("identity:$clientId", secretKey)
        val record = JSONObject()
            .put("version", 1)
            .put("clientId", clientId)
            .put("publicKey", Base64.encodeToString(publicKey, Base64.NO_WRAP))
            .put("wrappedSecret", Base64.encodeToString(wrapped, Base64.NO_WRAP))
        identityFile.writeText(record.toString(), Charsets.UTF_8)
        return ClientE2eeIdentity(clientId, publicKey, secretKey)
    }

    fun savePinnedDevice(device: PinnedDevice) = synchronized(lock) {
        require(device.deviceId.matches(Regex("[0-9a-f]{32}")))
        require(device.roomId.matches(Regex("[0-9a-f]{32}")))
        require(device.daemonPublicKey.size == 32)
        storageDir.mkdirs()
        val current = loadPinnedDevices().filterNot { it.deviceId == device.deviceId } + device
        writeDevicesLocked(current)
    }

    fun loadPinnedDevices(): List<PinnedDevice> = synchronized(lock) {
        if (!devicesFile.exists()) return emptyList()
        val envelope = JSONObject(devicesFile.readText(Charsets.UTF_8))
        val plaintext = unwrap("devices", Base64.decode(envelope.getString("wrapped"), Base64.NO_WRAP))
        val array = JSONArray(plaintext.toString(Charsets.UTF_8))
        return List(array.length()) { index ->
            val obj = array.getJSONObject(index)
            val rawLan = obj.optJSONArray("lanEndpoints")
            val lanEndpoints = if (rawLan == null) emptyList() else buildList {
                for (i in 0 until minOf(rawLan.length(), 8)) {
                    val ep = rawLan.optString(i).trim()
                    if (ep.isNotEmpty() && ep != "null") add(ep)
                }
            }
            PinnedDevice(
                deviceId = obj.getString("deviceId"),
                daemonPublicKey = Base64.decode(obj.getString("daemonPublicKey"), Base64.NO_WRAP),
                relayUrl = obj.getString("relayUrl"),
                relayId = obj.optString("relayId").takeIf { it.isNotBlank() && it != "null" },
                roomId = obj.getString("roomId"),
                revocationEpoch = obj.getLong("revocationEpoch"),
                routingEndpointId = obj.optString("routingEndpointId").takeIf { it.matches(Regex("[0-9a-f]{32}")) },
                lanEndpoints = lanEndpoints,
            )
        }
    }

    fun removeDevice(deviceId: String) = synchronized(lock) {
        val remaining = loadPinnedDevices().filterNot { it.deviceId == deviceId }
        if (remaining.isEmpty()) {
            devicesFile.delete()
        } else {
            writeDevicesLocked(remaining)
        }
    }

    private fun writeDevicesLocked(devices: List<PinnedDevice>) {
        val array = JSONArray()
        for (item in devices) {
            array.put(
                JSONObject()
                    .put("deviceId", item.deviceId)
                    .put("daemonPublicKey", Base64.encodeToString(item.daemonPublicKey, Base64.NO_WRAP))
                    .put("relayUrl", item.relayUrl)
                    .put("relayId", item.relayId)
                    .put("roomId", item.roomId)
                    .put("revocationEpoch", item.revocationEpoch)
                    .apply {
                        if (item.routingEndpointId != null) put("routingEndpointId", item.routingEndpointId)
                        if (item.lanEndpoints.isNotEmpty()) put("lanEndpoints", JSONArray(item.lanEndpoints.take(8)))
                    }
            )
        }
        val wrapped = wrap("devices", array.toString().toByteArray(Charsets.UTF_8))
        devicesFile.writeText(
            JSONObject().put("version", 1).put("wrapped", Base64.encodeToString(wrapped, Base64.NO_WRAP)).toString(),
            Charsets.UTF_8,
        )
    }

    fun clearAll() = synchronized(lock) {
        identityFile.delete()
        devicesFile.delete()
        routingFile.delete()
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (store.containsAlias(keystoreAlias)) {
            store.deleteEntry(keystoreAlias)
        }
    }

    private fun wrap(context: String, plaintext: ByteArray): ByteArray {
        val key = getOrCreateWrappingKey()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        cipher.updateAAD("tokenfly-keystore-v1:$keystoreAlias:$context".toByteArray(Charsets.UTF_8))
        val iv = cipher.iv
        require(iv.size == 12) { "Unexpected GCM IV length" }
        val ciphertext = cipher.doFinal(plaintext)
        return iv + ciphertext
    }

    private fun unwrap(context: String, blob: ByteArray): ByteArray {
        require(blob.size > 12 + 16) { "Corrupted wrapped E2EE record" }
        val key = getOrCreateWrappingKey()
        val iv = blob.copyOfRange(0, 12)
        val body = blob.copyOfRange(12, blob.size)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
        cipher.updateAAD("tokenfly-keystore-v1:$keystoreAlias:$context".toByteArray(Charsets.UTF_8))
        return cipher.doFinal(body)
    }

    private fun getOrCreateWrappingKey(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (!store.containsAlias(keystoreAlias)) {
            val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
            val spec = KeyGenParameterSpec.Builder(
                keystoreAlias,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setUserAuthenticationRequired(false)
                .build()
            generator.init(spec)
            generator.generateKey()
        }
        return store.getKey(keystoreAlias, null) as? SecretKey
            ?: throw IllegalStateException("AndroidKeyStore E2EE wrapping key is unavailable")
    }

    private companion object {
        const val DEFAULT_ALIAS = "tokenfly.e2ee.wrap.v1"
        val lock = Any()
    }
}
