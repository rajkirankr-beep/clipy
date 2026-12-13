import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  SafeAreaView,
  StatusBar,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Clipboard from 'expo-clipboard';
import * as SecureStore from 'expo-secure-store';

interface ServerConfig {
  host: string;
  ip: string;
  port: number;
  token: string;
}

interface ClipItem {
  id: string;
  text: string;
  source: string;
  timestamp: number;
}

const STORAGE_KEY = 'clipy_server_config_v2';

const THEME_KEY = 'clipy_theme';

// accent fills buttons and the switch; accentText is for accent-coloured words
const themes = {
  dark: {
    bg: '#000000', surface: '#161616', line: '#262626', text: '#EDEDED', muted: '#8A8A8A',
    ok: '#4ADE80', warn: '#F87171', accent: '#F2A93B', accentText: '#F2A93B', onAccent: '#1A1100',
  },
  light: {
    bg: '#FFFFFF', surface: '#F2F2F2', line: '#E2E2E2', text: '#141414', muted: '#666666',
    ok: '#15803D', warn: '#C62828', accent: '#F2A93B', accentText: '#8A5700', onAccent: '#1A1100',
  },
};

const formatTime = (seconds: number) =>
  new Date(seconds * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

export default function App() {
  const [isDark, setIsDark] = useState(true);
  const color = isDark ? themes.dark : themes.light;
  const styles = useMemo(() => makeStyles(color), [color]);

  const [config, setConfig] = useState<ServerConfig | null>(null);
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [connected, setConnected] = useState(false);
  const [statusText, setStatusText] = useState('Not paired');
  const [history, setHistory] = useState<ClipItem[]>([]);
  const [draftText, setDraftText] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannedLock, setScannedLock] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSyncedTextRef = useRef<string>('');

  // Load saved pairing credentials on launch
  useEffect(() => {
    (async () => {
      try {
        const saved = await SecureStore.getItemAsync(STORAGE_KEY);
        if (saved) setConfig(JSON.parse(saved));
      } catch (err) {
        console.warn('Failed to load saved config:', err);
      } finally {
        setLoadingConfig(false);
      }
    })();
  }, []);

  useEffect(() => {
    SecureStore.getItemAsync(THEME_KEY)
      .then((saved) => saved && setIsDark(saved === 'dark'))
      .catch((err) => console.warn('Failed to load theme:', err));
  }, []);

  const toggleTheme = (dark: boolean) => {
    setIsDark(dark);
    SecureStore.setItemAsync(THEME_KEY, dark ? 'dark' : 'light').catch((err) =>
      console.warn('Failed to save theme:', err)
    );
  };

  // Manage WebSocket connection & auto-reconnect
  useEffect(() => {
    if (!config) {
      setConnected(false);
      setStatusText('Not paired');
      return;
    }

    let isMounted = true;

    const connect = () => {
      if (!isMounted) return;
      const url = `ws://${config.ip}:${config.port}/ws?token=${encodeURIComponent(
        config.token
      )}&device=android`;

      setStatusText(`Connecting to ${config.host}`);
      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        if (!isMounted) return;
        setConnected(true);
        setStatusText(`Connected to ${config.host}`);
      };

      ws.onmessage = async (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'history' && Array.isArray(msg.items)) {
            setHistory(msg.items);
          } else if (msg.type === 'clip' && msg.item) {
            const incoming: ClipItem = msg.item;
            lastSyncedTextRef.current = incoming.text;
            await Clipboard.setStringAsync(incoming.text);
            setHistory((prev) => {
              const filtered = prev.filter((i) => i.id !== incoming.id);
              return [incoming, ...filtered].slice(0, 20);
            });
          }
        } catch (err) {
          console.warn('Malformed WS message:', err);
        }
      };

      ws.onerror = () => {
        if (!isMounted) return;
        setStatusText('Connection failed, retrying');
      };

      ws.onclose = (ev) => {
        if (!isMounted) return;
        setConnected(false);
        if (ev.code === 1008) {
          setStatusText('Pairing expired. Scan the QR again.');
          return;
        }
        setStatusText('Reconnecting');
        reconnectTimerRef.current = setTimeout(connect, 3000);
      };
    };

    connect();

    return () => {
      isMounted = false;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [config]);

  const sendClipToDesktop = useCallback(async (text: string) => {
    if (!text.trim()) return false;
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      Alert.alert('Not connected', 'Check that the server is running on your computer.');
      return false;
    }

    lastSyncedTextRef.current = text;
    wsRef.current.send(JSON.stringify({ type: 'clip', text }));

    const optimistic: ClipItem = {
      id: `${Date.now()}`,
      text,
      source: 'android',
      timestamp: Date.now() / 1000,
    };
    setHistory((prev) => [optimistic, ...prev].slice(0, 20));
    return true;
  }, []);

  // One button: sends the typed text, or the phone clipboard if the box is empty
  const handleSend = async () => {
    if (draftText.trim()) {
      if (await sendClipToDesktop(draftText)) setDraftText('');
      return;
    }
    const clip = await Clipboard.getStringAsync();
    if (!clip.trim()) {
      Alert.alert('Nothing to send', 'Copy or type some text first.');
      return;
    }
    await sendClipToDesktop(clip);
  };

  const handleCopyItem = async (item: ClipItem) => {
    lastSyncedTextRef.current = item.text;
    await Clipboard.setStringAsync(item.text);
    setCopiedId(item.id);
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = setTimeout(() => setCopiedId(null), 1500);
  };

  const openScanner = async () => {
    if (!permission?.granted) {
      const res = await requestPermission();
      if (!res.granted) {
        Alert.alert('Camera needed', 'Allow camera access to scan the QR code.');
        return;
      }
    }
    setScannedLock(false);
    setScannerOpen(true);
  };

  const handleBarcodeScanned = async ({ data }: { data: string }) => {
    if (scannedLock) return;
    setScannedLock(true);

    try {
      const parsed = JSON.parse(data);
      if (parsed.app !== 'clipy' || !parsed.ip || !parsed.port || !parsed.token) {
        throw new Error('This is not a clipy pairing code.');
      }
      const nextConfig: ServerConfig = {
        host: parsed.host || 'Desktop',
        ip: parsed.ip,
        port: Number(parsed.port),
        token: parsed.token,
      };
      await SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(nextConfig));
      setConfig(nextConfig);
      setScannerOpen(false);
    } catch (err: any) {
      Alert.alert('Could not pair', err?.message || 'Could not read the QR code.', [
        { text: 'Try again', onPress: () => setScannedLock(false) },
      ]);
    }
  };

  const unpair = async () => {
    await SecureStore.deleteItemAsync(STORAGE_KEY);
    setConfig(null);
    setHistory([]);
  };

  const openDeviceMenu = () => {
    if (!config) return;
    Alert.alert(config.host, config.ip, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Unpair', style: 'destructive', onPress: unpair },
      { text: 'Scan again', onPress: openScanner },
    ]);
  };

  if (loadingConfig) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={color.text} />
      </View>
    );
  }

  return (
    <SafeAreaView style={styles.screen}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} />

      <KeyboardAvoidingView style={styles.flex} behavior="padding">
        <View style={styles.header}>
          <View style={styles.flex}>
            <Text style={styles.title}>clipy</Text>
            <View style={styles.statusRow}>
              <View
                style={[
                  styles.dot,
                  { backgroundColor: connected ? color.ok : config ? color.warn : color.muted },
                ]}
              />
              <Text style={styles.muted}>{statusText}</Text>
            </View>
          </View>
          <View style={styles.themeToggle}>
            <Text style={styles.muted}>Dark</Text>
            <Switch
              value={isDark}
              onValueChange={toggleTheme}
              trackColor={{ false: color.line, true: color.accent }}
              thumbColor="#FFFFFF"
              accessibilityLabel="Dark mode"
            />
          </View>
          {config && (
            <Pressable onPress={openDeviceMenu} hitSlop={12} accessibilityRole="button">
              <Text style={styles.link}>Device</Text>
            </Pressable>
          )}
        </View>

        {!config ? (
          <View style={styles.pairing}>
            <Text style={styles.pairTitle}>Pair with your computer</Text>
            <Text style={[styles.muted, styles.centerText]}>
              Start the clipy server, then scan the QR code shown in the terminal.
            </Text>
            <Pressable
              style={({ pressed }) => [styles.button, pressed && styles.pressed]}
              onPress={openScanner}
              accessibilityRole="button"
            >
              <Text style={styles.buttonText}>Scan QR code</Text>
            </Pressable>
          </View>
        ) : (
          <>
            <FlatList
              style={styles.flex}
              data={history}
              keyExtractor={(item, idx) => `${item.id}-${idx}`}
              keyboardShouldPersistTaps="handled"
              ItemSeparatorComponent={() => <View style={styles.separator} />}
              ListEmptyComponent={
                <Text style={[styles.muted, styles.centerText, styles.empty]}>
                  Text you copy on your computer shows up here.
                </Text>
              }
              renderItem={({ item }) => (
                <Pressable
                  style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
                  onPress={() => handleCopyItem(item)}
                  accessibilityHint="Copies this text"
                >
                  <Text style={styles.clipText} numberOfLines={3}>
                    {item.text}
                  </Text>
                  <Text style={[styles.meta, copiedId === item.id && styles.copied]}>
                    {copiedId === item.id
                      ? 'Copied'
                      : `From ${item.source === 'android' ? 'phone' : 'computer'}, ${formatTime(
                          item.timestamp
                        )}`}
                  </Text>
                </Pressable>
              )}
            />

            <View style={styles.composer}>
              <TextInput
                style={styles.input}
                placeholder="Type a message"
                placeholderTextColor={color.muted}
                value={draftText}
                onChangeText={setDraftText}
                multiline
              />
              <Pressable
                style={({ pressed }) => [
                  styles.button,
                  pressed && styles.pressed,
                  !connected && styles.disabled,
                ]}
                onPress={handleSend}
                disabled={!connected}
                accessibilityRole="button"
              >
                <Text style={styles.buttonText}>
                  {draftText.trim() ? 'Send' : 'Send clipboard'}
                </Text>
              </Pressable>
            </View>
          </>
        )}
      </KeyboardAvoidingView>

      <Modal
        visible={scannerOpen}
        animationType="slide"
        onRequestClose={() => setScannerOpen(false)}
      >
        <View style={styles.scanner}>
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={scannedLock ? undefined : handleBarcodeScanned}
          />
          <View style={styles.scannerOverlay}>
            <Text style={styles.scannerTitle}>Point at the QR code</Text>
            <View style={styles.frame} />
            <Pressable
              style={({ pressed }) => [styles.button, pressed && styles.pressed]}
              onPress={() => setScannerOpen(false)}
              accessibilityRole="button"
            >
              <Text style={styles.buttonText}>Cancel</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const makeStyles = (color: typeof themes.dark) => StyleSheet.create({
  flex: { flex: 1 },
  center: { flex: 1, backgroundColor: color.bg, alignItems: 'center', justifyContent: 'center' },
  centerText: { textAlign: 'center', lineHeight: 20 },
  screen: {
    flex: 1,
    backgroundColor: color.bg,
    paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight : 0,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.line,
  },
  title: { color: color.text, fontSize: 22, fontWeight: '600' },
  statusRow: { flexDirection: 'row', alignItems: 'center', marginTop: 4 },
  dot: { width: 7, height: 7, borderRadius: 4, marginRight: 8 },
  muted: { color: color.muted, fontSize: 13 },
  link: { color: color.accentText, fontWeight: '600', fontSize: 14 },
  pairing: { flex: 1, justifyContent: 'center', paddingHorizontal: 32, gap: 12 },
  pairTitle: { color: color.text, fontSize: 18, fontWeight: '600', textAlign: 'center' },
  empty: { marginTop: 64, paddingHorizontal: 32 },
  row: { paddingHorizontal: 20, paddingVertical: 14 },
  rowPressed: { backgroundColor: color.surface },
  separator: { height: StyleSheet.hairlineWidth, backgroundColor: color.line, marginLeft: 20 },
  clipText: { color: color.text, fontSize: 15, lineHeight: 21 },
  meta: { color: color.muted, fontSize: 12, marginTop: 6 },
  copied: { color: color.accentText },
  composer: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 24,
    gap: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.line,
  },
  input: {
    backgroundColor: color.surface,
    borderRadius: 12,
    color: color.text,
    fontSize: 15,
    paddingHorizontal: 14,
    paddingVertical: 12,
    maxHeight: 110,
  },
  button: {
    backgroundColor: color.accent,
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: 24,
    alignItems: 'center',
  },
  buttonText: { color: color.onAccent, fontSize: 15, fontWeight: '600' },
  pressed: { opacity: 0.75 },
  disabled: { opacity: 0.35 },
  scanner: { flex: 1, backgroundColor: '#000000' },
  themeToggle: { flexDirection: 'row', alignItems: 'center', gap: 6, marginRight: 16 },
  scannerTitle: {
    color: '#FFFFFF', fontSize: 18, fontWeight: '600',
    backgroundColor: 'rgba(0,0,0,0.6)', paddingHorizontal: 16, paddingVertical: 8, borderRadius: 8,
  },
  scannerOverlay: {
    flex: 1,
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 64,
  },
  frame: { width: 240, height: 240, borderWidth: 2, borderColor: color.accent, borderRadius: 20 },
});