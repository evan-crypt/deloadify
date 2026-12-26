package com.deloadify;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.Signature;

public final class HeadsetKey {
    private static final String STORE = "AndroidKeyStore";
    private static final String NAME = "deloadify";

    private HeadsetKey() {}

    public static synchronized String get() throws Exception {
        try {
            sign("test");
        } catch (Exception error) {
            create();
        }
        return encode(open().getCertificate(NAME).getPublicKey().getEncoded());
    }

    public static synchronized String sign(String text) throws Exception {
        PrivateKey key = (PrivateKey) open().getKey(NAME, null);
        Signature signer = Signature.getInstance("SHA256withECDSA");
        signer.initSign(key);
        signer.update(text.getBytes(StandardCharsets.UTF_8));
        return encode(signer.sign());
    }

    private static KeyStore open() throws Exception {
        KeyStore store = KeyStore.getInstance(STORE);
        store.load(null);
        return store;
    }

    private static void create() throws Exception {
        open().deleteEntry(NAME);
        KeyPairGenerator maker = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, STORE);
        maker.initialize(new KeyGenParameterSpec.Builder(NAME, KeyProperties.PURPOSE_SIGN)
            .setKeySize(256)
            .setDigests(KeyProperties.DIGEST_SHA256)
            .build());
        maker.generateKeyPair();
    }

    private static String encode(byte[] data) {
        return Base64.encodeToString(data, Base64.NO_WRAP);
    }
}
