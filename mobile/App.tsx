import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  SafeAreaView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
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

export default function App() {
  const [config, setConfig] = useState<ServerConfig | null>(null);
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [connected, setConnected] = useState(false);
  const [statusText, setStatusText] = useState('Not paired');
  const [history, setHistory] = useState<ClipItem[]>([]);
  const [draftText, setDraftText] = useState('');

  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannedLock, setScannedLock] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSyncedTextRef = useRef<string>('');

  // Load saved pairing credentials on launch
  useEffect(() => {
    (async () => {
      try {
        const saved = await SecureStore.getItemAsync(STORAGE_KEY);
        if (saved) {
          setConfig(JSON.parse(saved));
        }
      } catch (err) {
        console.warn('Failed to load saved config:', err);
      } finally {
        setLoadingConfig(false);
      }
    })();
  }, []);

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

      setStatusText(`Connecting to ${config.host}...`);
      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        if (!isMounted) return;
        setConnected(true);
        setStatusText(`Connected • ${config.host} (${config.ip})`);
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
        setStatusText('Connection error — retrying...');
      };

      ws.onclose = (ev) => {
        if (!isMounted) return;
        setConnected(false);
        if (ev.code === 1008) {
          setStatusText('Invalid token — scan QR again');
          return;
        }
        setStatusText('Disconnected — reconnecting in 3s...');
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

  const sendClipToDesktop = useCallback(
    async (text: string) => {
      const cleaned = text.trim();
      if (!cleaned) {
        Alert.alert('Empty', 'Nothing to send.');
        return;
      }
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        Alert.alert('Offline', 'Not connected to your desktop server.');
        return;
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
    },
    []
  );

  const handleSendPhoneClipboard = async () => {
    const clip = await Clipboard.getStringAsync();
    if (!clip) {
      Alert.alert('Clipboard Empty', 'Copy some text on your phone first.');
      return;
    }
    await sendClipToDesktop(clip);
  };

  const handleSendDraft = async () => {
    if (!draftText.trim()) return;
    await sendClipToDesktop(draftText);
    setDraftText('');
  };

  const handleCopyItem = async (text: string) => {
    lastSyncedTextRef.current = text;
    await Clipboard.setStringAsync(text);
    Alert.alert('Copied', 'Snippet copied to phone clipboard.');
  };

  const openScanner = async () => {
    if (!permission?.granted) {
      const res = await requestPermission();
      if (!res.granted) {
        Alert.alert('Camera Needed', 'Allow camera access to scan the terminal QR.');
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
        throw new Error('Not a valid clipy v2 QR code.');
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
      Alert.alert('Invalid QR', err?.message || 'Could not read pairing QR code.', [
        { text: 'Try Again', onPress: () => setScannedLock(false) },
      ]);
    }
  };

  const handleUnpair = async () => {
    await SecureStore.deleteItemAsync(STORAGE_KEY);
    setConfig(null);
    setHistory([]);
  };

  if (loadingConfig) {
    return (
      <SafeAreaView style={styles.center}>
        <ActivityIndicator size="large" color="#E2FF32" />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor="#101214" />

      {/* Header */}
      <View style={styles.header}>
        <View>
          <Text style={styles.title}>clipy</Text>
          <View style={styles.statusRow}>
            <View
              style={[
                styles.dot,
                { backgroundColor: connected ? '#E2FF32' : '#FF5252' },
              ]}
            />
            <Text style={styles.statusText}>{statusText}</Text>
          </View>
        </View>

        <TouchableOpacity style={styles.scanBtn} onPress={openScanner}>
          <Text style={styles.scanBtnText}>{config ? 'Re-Pair' : 'Scan QR'}</Text>
        </TouchableOpacity>
      </View>

      {/* Primary One-Tap Clipboard Push */}
      <TouchableOpacity
        style={[styles.primaryBtn, !connected && styles.disabledBtn]}
        onPress={handleSendPhoneClipboard}
        disabled={!connected}
      >
        <Text style={styles.primaryBtnText}>Send Phone Clipboard → PC</Text>
      </TouchableOpacity>

      {/* Quick Text / Snippet Box */}
      <View style={styles.inputRow}>
        <TextInput
          style={styles.input}
          placeholder="Type or paste snippet to push..."
          placeholderTextColor="#6E7681"
          value={draftText}
          onChangeText={setDraftText}
          multiline
        />
        <TouchableOpacity
          style={[styles.sendSmallBtn, !connected && styles.disabledBtn]}
          onPress={handleSendDraft}
          disabled={!connected}
        >
          <Text style={styles.sendSmallBtnText}>Push</Text>
        </TouchableOpacity>
      </View>

      {/* History List */}
      <View style={styles.listHeader}>
        <Text style={styles.sectionTitle}>Synced Clips ({history.length})</Text>
        {config && (
          <TouchableOpacity onPress={handleUnpair}>
            <Text style={styles.unpairText}>Unpair</Text>
          </TouchableOpacity>
        )}
      </View>

      <FlatList
        data={history}
        keyExtractor={(item, idx) => `${item.id}-${idx}`}
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={
          <Text style={styles.emptyText}>
            {config
              ? 'Copy anything on your PC—it will appear here automatically.'
              : 'Tap "Scan QR" and point your camera at the Python terminal.'}
          </Text>
        }
        renderItem={({ item }) => (
          <TouchableOpacity
            style={styles.card}
            onPress={() => handleCopyItem(item.text)}
          >
            <View style={styles.cardMeta}>
              <Text style={styles.badge}>{item.source.toUpperCase()}</Text>
              <Text style={styles.tapHint}>Tap to copy</Text>
            </View>
            <Text style={styles.clipText} numberOfLines={5}>
              {item.text}
            </Text>
          </TouchableOpacity>
        )}
      />

      {/* QR Scanner Modal */}
      <Modal visible={scannerOpen} animationType="slide">
        <View style={styles.scannerContainer}>
          <CameraView
            style={StyleSheet.absoluteFillObject}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={scannedLock ? undefined : handleBarcodeScanned}
          />
          <View style={styles.scannerOverlay}>
            <Text style={styles.scannerTitle}>Scan clipy Terminal QR</Text>
            <View style={styles.reticle} />
            <TouchableOpacity
              style={styles.cancelBtn}
              onPress={() => setScannerOpen(false)}
            >
              <Text style={styles.cancelBtnText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    backgroundColor: '#101214',
    alignItems: 'center',
    justifyContent: 'center',
  },
  container: {
    flex: 1,
    backgroundColor: '#101214',
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
  },
  title: {
    color: '#F0F6FC',
    fontSize: 26,
    fontWeight: '700',
    letterSpacing: -0.5,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 4,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginRight: 6,
  },
  statusText: {
    color: '#8B949E',
    fontSize: 12,
  },
  scanBtn: {
    backgroundColor: '#1B2024',
    borderWidth: 1,
    borderColor: '#30363D',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
  },
  scanBtnText: {
    color: '#E2FF32',
    fontWeight: '600',
    fontSize: 13,
  },
  primaryBtn: {
    backgroundColor: '#E2FF32',
    paddingVertical: 14,
    borderRadius: 10,
    alignItems: 'center',
    marginBottom: 12,
  },
  disabledBtn: {
    opacity: 0.4,
  },
  primaryBtnText: {
    color: '#101214',
    fontWeight: '700',
    fontSize: 15,
  },
  inputRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 18,
  },
  input: {
    flex: 1,
    backgroundColor: '#161B22',
    borderWidth: 1,
    borderColor: '#30363D',
    borderRadius: 10,
    color: '#F0F6FC',
    paddingHorizontal: 12,
    paddingVertical: 10,
    maxHeight: 90,
    fontSize: 14,
  },
  sendSmallBtn: {
    backgroundColor: '#21262D',
    borderWidth: 1,
    borderColor: '#30363D',
    borderRadius: 10,
    paddingHorizontal: 16,
    justifyContent: 'center',
  },
  sendSmallBtnText: {
    color: '#F0F6FC',
    fontWeight: '600',
  },
  listHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  sectionTitle: {
    color: '#8B949E',
    fontSize: 12,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
  },
  unpairText: {
    color: '#FF7B72',
    fontSize: 12,
  },
  listContent: {
    paddingBottom: 24,
    gap: 10,
  },
  emptyText: {
    color: '#6E7681',
    textAlign: 'center',
    marginTop: 40,
    fontSize: 14,
    lineHeight: 20,
  },
  card: {
    backgroundColor: '#161B22',
    borderWidth: 1,
    borderColor: '#30363D',
    borderRadius: 10,
    padding: 12,
  },
  cardMeta: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
  badge: {
    color: '#E2FF32',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.6,
  },
  tapHint: {
    color: '#6E7681',
    fontSize: 11,
  },
  clipText: {
    color: '#E6EDF3',
    fontSize: 13,
    lineHeight: 19,
  },
  scannerContainer: {
    flex: 1,
    backgroundColor: '#000',
  },
  scannerOverlay: {
    flex: 1,
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 60,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  scannerTitle: {
    color: '#FFF',
    fontSize: 18,
    fontWeight: '700',
  },
  reticle: {
    width: 240,
    height: 240,
    borderWidth: 2,
    borderColor: '#E2FF32',
    borderRadius: 16,
  },
  cancelBtn: {
    backgroundColor: '#161B22',
    paddingHorizontal: 28,
    paddingVertical: 12,
    borderRadius: 10,
  },
  cancelBtnText: {
    color: '#FFF',
    fontWeight: '600',
  },
});