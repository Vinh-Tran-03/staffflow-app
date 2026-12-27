import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  Modal,
  StyleSheet,
  TouchableOpacity,
  Platform,
  PermissionsAndroid,
  ActivityIndicator,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { WebView } from 'react-native-webview';
import { CallSession } from '../types/models';
import {
  addCallIceCandidate,
  answerRealtimeCall,
  endRealtimeCall,
  rejectRealtimeCall,
  saveCallAnswerSdp,
  saveCallOfferSdp,
} from '../services/callService';
import { getActiveProjectId } from '../config/firebase';
import { DEFAULT_WEB_UPDATE_URL } from '../config/appVersion';
import {
  startIncomingCallRingtone,
  stopIncomingCallRingtone,
} from '../utils/ringtone';
import { COLORS } from '../theme/colors';

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
};

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

interface Props {
  call: CallSession | null;
  myUserId: string;
  onDismissLocal: () => void;
}

export function CallModal({ call, myUserId, onDismissLocal }: Props) {
  const [muted, setMuted] = useState(false);
  const [camOff, setCamOff] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [connState, setConnState] = useState<string>('Đang kết nối...');
  const [localAccepted, setLocalAccepted] = useState(false);
  const [nativePermsReady, setNativePermsReady] = useState(Platform.OS !== 'android');
  const [remoteTrackTick, setRemoteTrackTick] = useState(0);

  // Web-only WebRTC refs
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteMediaRef = useRef<HTMLVideoElement | null>(null);
  const appliedRemoteSdpRef = useRef<string | null>(null);
  const appliedCandidatesRef = useRef<Set<string>>(new Set());

  const callId = call?.id ?? null;
  const isCaller = Boolean(call && call.callerUserId === myUserId);
  const isIncomingRinging = Boolean(
    call && !isCaller && call.status === 'ringing' && !localAccepted
  );
  const isActiveCall = Boolean(
    call && (isCaller || localAccepted || call.status === 'connected')
  );

  // Reset local state when switching calls
  useEffect(() => {
    setMuted(false);
    setCamOff(false);
    setElapsedSec(0);
    setLocalAccepted(false);
    setConnState('Đang đổ chuông...');
    setRemoteTrackTick(0);
    remoteStreamRef.current = null;
    appliedRemoteSdpRef.current = null;
    appliedCandidatesRef.current.clear();
  }, [callId]);

  // Play iPhone-style ringtone on Web/iOS and default system ringtone + vibration on Android
  useEffect(() => {
    if (isIncomingRinging) {
      startIncomingCallRingtone();
      return () => stopIncomingCallRingtone();
    }
    stopIncomingCallRingtone();
    return undefined;
  }, [isIncomingRinging]);

  // Ensure Android runtime permissions (RECORD_AUDIO + CAMERA) are granted BEFORE loading WebView WebRTC
  useEffect(() => {
    if (Platform.OS !== 'android' || !call || !isActiveCall) return;
    let cancelled = false;
    setNativePermsReady(false);
    const reqList =
      call.mode === 'video'
        ? [
            PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
            PermissionsAndroid.PERMISSIONS.CAMERA,
          ]
        : [PermissionsAndroid.PERMISSIONS.RECORD_AUDIO];
    void PermissionsAndroid.requestMultiple(reqList)
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setNativePermsReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [call?.id, call?.mode, isActiveCall]);

  // Live duration timer once connected
  useEffect(() => {
    if (!call || call.status !== 'connected') {
      setElapsedSec(0);
      return;
    }
    const startTs = call.answeredAt ? new Date(call.answeredAt).getTime() : Date.now();
    const tick = () => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - startTs) / 1000)));
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [call?.id, call?.status, call?.answeredAt]);

  // Re-bind remote stream to <video> whenever track arrives or video element mounts (Web)
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    if (remoteMediaRef.current && remoteStreamRef.current) {
      if (remoteMediaRef.current.srcObject !== remoteStreamRef.current) {
        remoteMediaRef.current.srcObject = remoteStreamRef.current;
      }
      void remoteMediaRef.current.play().catch(() => {});
    }
    if (localVideoRef.current && localStreamRef.current && call?.mode === 'video') {
      if (localVideoRef.current.srcObject !== localStreamRef.current) {
        localVideoRef.current.srcObject = localStreamRef.current;
      }
      void localVideoRef.current.play().catch(() => {});
    }
  }, [remoteTrackTick, isActiveCall, call?.mode]);

  // Web / iOS PWA direct WebRTC P2P engine via Firestore signaling
  useEffect(() => {
    if (Platform.OS !== 'web' || !call || !isActiveCall) return;
    if (typeof window === 'undefined' || typeof RTCPeerConnection === 'undefined') {
      setConnState('Trình duyệt không hỗ trợ WebRTC');
      return;
    }

    let cancelled = false;

    const cleanupWebRtc = () => {
      if (pcRef.current) {
        try {
          pcRef.current.close();
        } catch {
          // Ignore
        }
        pcRef.current = null;
      }
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((t) => t.stop());
        localStreamRef.current = null;
      }
      remoteStreamRef.current = null;
    };

    const startWebRtc = async () => {
      try {
        setConnState(isCaller ? 'Đang đổ chuông & mở camera/micro...' : 'Đang kết nối camera/micro...');
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: true,
          video:
            call.mode === 'video'
              ? { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }
              : false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        localStreamRef.current = stream;
        if (localVideoRef.current && call.mode === 'video') {
          localVideoRef.current.srcObject = stream;
          void localVideoRef.current.play().catch(() => {});
        }

        const pc = new RTCPeerConnection(RTC_CONFIG);
        pcRef.current = pc;

        stream.getTracks().forEach((track) => pc.addTrack(track, stream));

        pc.ontrack = (event) => {
          let remoteStream = event.streams?.[0] ?? null;
          if (!remoteStream) {
            if (!remoteStreamRef.current) {
              remoteStreamRef.current = new MediaStream();
            }
            if (!remoteStreamRef.current.getTracks().some((t) => t.id === event.track.id)) {
              remoteStreamRef.current.addTrack(event.track);
            }
            remoteStream = remoteStreamRef.current;
          } else {
            remoteStreamRef.current = remoteStream;
          }
          if (remoteMediaRef.current) {
            remoteMediaRef.current.srcObject = remoteStream;
            void remoteMediaRef.current.play().catch(() => {});
          }
          setRemoteTrackTick((n) => n + 1);
          setConnState('Đã kết nối thời gian thực');
        };

        pc.onicecandidate = (event) => {
          if (event.candidate) {
            void addCallIceCandidate(
              call.id,
              isCaller ? 'caller' : 'callee',
              JSON.stringify(event.candidate.toJSON())
            ).catch(() => {});
          }
        };

        pc.onconnectionstatechange = () => {
          if (pc.connectionState === 'connected') {
            setConnState('Đã kết nối thời gian thực');
          } else if (pc.connectionState === 'connecting') {
            setConnState('Đang thiết lập kết nối...');
          } else if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') {
            setConnState('Tín hiệu yếu, đang thử nối lại...');
          }
        };

        if (isCaller) {
          const offer = await pc.createOffer({
            offerToReceiveAudio: true,
            offerToReceiveVideo: call.mode === 'video',
          });
          await pc.setLocalDescription(offer);
          await saveCallOfferSdp(call.id, JSON.stringify(offer));
        }
      } catch (err: unknown) {
        setConnState(
          err instanceof Error
            ? `Không thể mở micro/camera: ${err.message}`
            : 'Vui lòng cấp quyền Micro/Camera cho trình duyệt.'
        );
      }
    };

    void startWebRtc();
    return () => {
      cancelled = true;
      cleanupWebRtc();
    };
  }, [call?.id, isActiveCall, isCaller]);

  // Apply remote SDP & flush ICE candidates ONLY AFTER pc.remoteDescription is set (fixes black remote video!)
  useEffect(() => {
    if (Platform.OS !== 'web' || !call || !pcRef.current) return;
    const pc = pcRef.current;

    const flushRemoteCandidates = async () => {
      if (!pc.remoteDescription) return;
      const remoteCandidates = isCaller
        ? call.calleeCandidates ?? []
        : call.callerCandidates ?? [];
      for (const raw of remoteCandidates) {
        if (!raw || appliedCandidatesRef.current.has(raw)) continue;
        try {
          const cand = JSON.parse(raw) as RTCIceCandidateInit;
          await pc.addIceCandidate(new RTCIceCandidate(cand));
          appliedCandidatesRef.current.add(raw);
        } catch {
          // Retry on next snapshot if transient
        }
      }
    };

    const syncSignaling = async () => {
      try {
        if (!isCaller && call.offerSdp && appliedRemoteSdpRef.current !== call.offerSdp) {
          appliedRemoteSdpRef.current = call.offerSdp;
          const offer = JSON.parse(call.offerSdp) as RTCSessionDescriptionInit;
          await pc.setRemoteDescription(new RTCSessionDescription(offer));
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          await saveCallAnswerSdp(call.id, JSON.stringify(answer));
        }

        if (isCaller && call.answerSdp && appliedRemoteSdpRef.current !== call.answerSdp) {
          appliedRemoteSdpRef.current = call.answerSdp;
          const answer = JSON.parse(call.answerSdp) as RTCSessionDescriptionInit;
          await pc.setRemoteDescription(new RTCSessionDescription(answer));
        }

        await flushRemoteCandidates();
      } catch {
        // Ignore transient signaling race
      }
    };

    void syncSignaling();
  }, [call, isCaller]);

  if (!call) return null;

  const peerTitle = isCaller
    ? call.calleeName
    : call.scope === 'team'
      ? `${call.callerName} (Cuộc gọi nhóm)`
      : call.callerName;

  const handleAccept = async () => {
    stopIncomingCallRingtone();
    setLocalAccepted(true);
    try {
      await answerRealtimeCall(call.id);
    } catch {
      // Proceed
    }
  };

  const handleReject = async () => {
    stopIncomingCallRingtone();
    try {
      await rejectRealtimeCall(call.id);
    } finally {
      onDismissLocal();
    }
  };

  const handleEnd = async () => {
    stopIncomingCallRingtone();
    try {
      await endRealtimeCall(call.id);
    } finally {
      onDismissLocal();
    }
  };

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    if (localStreamRef.current) {
      localStreamRef.current.getAudioTracks().forEach((t) => {
        t.enabled = !next;
      });
    }
  };

  const toggleCamera = () => {
    const next = !camOff;
    setCamOff(next);
    if (localStreamRef.current) {
      localStreamRef.current.getVideoTracks().forEach((t) => {
        t.enabled = !next;
      });
    }
  };

  const baseWebUrl = DEFAULT_WEB_UPDATE_URL.replace(/\/$/, '');
  const nativeCallBridgeUrl = `${baseWebUrl}/call.html?callId=${encodeURIComponent(
    call.id
  )}&role=${isCaller ? 'caller' : 'callee'}&mode=${call.mode}&projectId=${encodeURIComponent(
    getActiveProjectId()
  )}&peer=${encodeURIComponent(peerTitle)}&v=14`;

  return (
    <Modal visible animationType="slide" transparent={false} onRequestClose={handleEnd}>
      <View style={styles.root}>
        {/* Top bar */}
        <View style={styles.topBar}>
          <View style={styles.modeChip}>
            <Ionicons
              name={call.mode === 'video' ? 'videocam' : 'call'}
              size={14}
              color="#38BDF8"
            />
            <Text style={styles.modeChipText}>
              {call.mode === 'video' ? 'Cuộc gọi Video thời gian thực' : 'Cuộc gọi thoại thời gian thực'}
            </Text>
          </View>
        </View>

        {isIncomingRinging ? (
          /* Incoming Ringing Overlay */
          <View style={styles.centerStage}>
            <View style={styles.ringAvatar}>
              <Ionicons
                name={call.mode === 'video' ? 'videocam' : 'call'}
                size={46}
                color="#FFFFFF"
              />
            </View>
            <Text style={styles.peerName}>{peerTitle}</Text>
            <Text style={styles.statusText}>
              {call.mode === 'video'
                ? 'Đang gọi video cho bạn...'
                : 'Đang gọi thoại cho bạn...'}
            </Text>

            <View style={styles.incomingActions}>
              <TouchableOpacity style={styles.declineBtn} onPress={handleReject}>
                <Ionicons name="close" size={30} color="#FFFFFF" />
                <Text style={styles.actionBtnLabel}>Từ chối</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.acceptBtn} onPress={handleAccept}>
                <Ionicons name="call" size={28} color="#FFFFFF" />
                <Text style={styles.actionBtnLabel}>Nghe máy</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : Platform.OS === 'web' ? (
          /* Web / iOS PWA Inline WebRTC Stage */
          <View style={styles.activeStage}>
            {call.mode === 'video' ? (
              <View style={styles.videoStage}>
                {React.createElement('video', {
                  ref: remoteMediaRef,
                  autoPlay: true,
                  playsInline: true,
                  style: {
                    width: '100%',
                    height: '100%',
                    objectFit: 'cover',
                    backgroundColor: '#020617',
                    borderRadius: 18,
                  },
                })}
                <View style={styles.videoStatusPill}>
                  <Text style={styles.videoStatusPillText}>
                    {call.status === 'connected' ? formatDuration(elapsedSec) : connState}
                  </Text>
                </View>
                <View style={styles.localPip}>
                  {React.createElement('video', {
                    ref: localVideoRef,
                    autoPlay: true,
                    playsInline: true,
                    muted: true,
                    style: {
                      width: '100%',
                      height: '100%',
                      objectFit: 'cover',
                      transform: 'scaleX(-1)',
                    },
                  })}
                </View>
              </View>
            ) : (
              <View style={styles.centerStage}>
                {React.createElement('video', {
                  ref: remoteMediaRef,
                  autoPlay: true,
                  playsInline: true,
                  style: { width: 1, height: 1, opacity: 0 },
                })}
                <View style={styles.activeAvatar}>
                  <Ionicons name="person" size={48} color="#FFFFFF" />
                </View>
                <Text style={styles.peerName}>{peerTitle}</Text>
                <Text style={styles.timerText}>
                  {call.status === 'connected' ? formatDuration(elapsedSec) : connState}
                </Text>
                {call.status === 'connected' ? (
                  <Text style={styles.subStatus}>{connState}</Text>
                ) : null}
              </View>
            )}

            <View style={styles.controlsBar}>
              <TouchableOpacity
                style={[styles.ctrlBtn, muted && styles.ctrlBtnActive]}
                onPress={toggleMute}
              >
                <Ionicons
                  name={muted ? 'mic-off' : 'mic'}
                  size={24}
                  color="#FFFFFF"
                />
                <Text style={styles.ctrlLabel}>{muted ? 'Đã tắt mic' : 'Micro'}</Text>
              </TouchableOpacity>

              {call.mode === 'video' ? (
                <TouchableOpacity
                  style={[styles.ctrlBtn, camOff && styles.ctrlBtnActive]}
                  onPress={toggleCamera}
                >
                  <Ionicons
                    name={camOff ? 'videocam-off' : 'videocam'}
                    size={24}
                    color="#FFFFFF"
                  />
                  <Text style={styles.ctrlLabel}>{camOff ? 'Tắt cam' : 'Camera'}</Text>
                </TouchableOpacity>
              ) : null}

              <TouchableOpacity style={styles.endCallBtn} onPress={handleEnd}>
                <Ionicons
                  name="call"
                  size={26}
                  color="#FFFFFF"
                  style={{ transform: [{ rotate: '135deg' }] }}
                />
                <Text style={styles.ctrlLabel}>Kết thúc</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : (
          /* Android / iOS Native Embedded WebRTC Bridge */
          <View style={styles.nativeBridgeWrap}>
            <View style={styles.nativeHeaderInfo}>
              <Text style={styles.nativePeer}>{peerTitle}</Text>
              <Text style={styles.nativeTimer}>
                {call.status === 'connected'
                  ? `Đã kết nối • ${formatDuration(elapsedSec)}`
                  : 'Đang đổ chuông...'}
              </Text>
            </View>

            <View style={styles.webViewBox}>
              {nativePermsReady ? (
                <WebView
                  source={{ uri: nativeCallBridgeUrl }}
                  style={{ flex: 1, backgroundColor: '#020617' }}
                  javaScriptEnabled
                  domStorageEnabled
                  allowsInlineMediaPlayback
                  mediaPlaybackRequiresUserAction={false}
                  mediaCapturePermissionGrantType="grant"
                  startInLoadingState
                  renderLoading={() => (
                    <View style={styles.wvLoading}>
                      <ActivityIndicator size="large" color="#38BDF8" />
                      <Text style={styles.wvLoadingText}>Đang khởi tạo kênh gọi thời gian thực...</Text>
                    </View>
                  )}
                />
              ) : (
                <View style={styles.wvLoading}>
                  <ActivityIndicator size="large" color="#38BDF8" />
                  <Text style={styles.wvLoadingText}>Đang xin quyền Camera & Micro...</Text>
                </View>
              )}
            </View>

            <View style={styles.nativeFooter}>
              <TouchableOpacity style={styles.endCallWideBtn} onPress={handleEnd}>
                <Ionicons
                  name="call"
                  size={20}
                  color="#FFFFFF"
                  style={{ transform: [{ rotate: '135deg' }] }}
                />
                <Text style={styles.endCallWideText}>Kết thúc cuộc gọi</Text>
              </TouchableOpacity>
            </View>
          </View>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#020617',
    paddingTop: 36,
    paddingBottom: 24,
  },
  topBar: {
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingBottom: 10,
  },
  modeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(56, 189, 248, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.35)',
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
  },
  modeChipText: {
    color: '#E0F2FE',
    fontSize: 12,
    fontWeight: '700',
  },
  centerStage: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    gap: 12,
  },
  ringAvatar: {
    width: 112,
    height: 112,
    borderRadius: 56,
    backgroundColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 4,
    borderColor: 'rgba(56, 189, 248, 0.5)',
  },
  activeAvatar: {
    width: 104,
    height: 104,
    borderRadius: 52,
    backgroundColor: '#1E293B',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: '#38BDF8',
  },
  peerName: {
    color: '#FFFFFF',
    fontSize: 24,
    fontWeight: '800',
    textAlign: 'center',
  },
  statusText: {
    color: '#94A3B8',
    fontSize: 15,
    fontWeight: '600',
  },
  timerText: {
    color: '#38BDF8',
    fontSize: 20,
    fontWeight: '800',
  },
  subStatus: {
    color: '#94A3B8',
    fontSize: 12.5,
  },
  incomingActions: {
    flexDirection: 'row',
    gap: 36,
    marginTop: 34,
  },
  declineBtn: {
    width: 78,
    height: 78,
    borderRadius: 39,
    backgroundColor: '#DC2626',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  acceptBtn: {
    width: 78,
    height: 78,
    borderRadius: 39,
    backgroundColor: '#16A34A',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  actionBtnLabel: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
  },
  activeStage: {
    flex: 1,
    justifyContent: 'space-between',
    paddingHorizontal: 16,
  },
  videoStage: {
    flex: 1,
    borderRadius: 18,
    overflow: 'hidden',
    backgroundColor: '#0F172A',
    marginVertical: 10,
    position: 'relative',
  },
  videoStatusPill: {
    position: 'absolute',
    top: 12,
    left: 12,
    backgroundColor: 'rgba(2, 6, 23, 0.65)',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  videoStatusPillText: {
    color: '#E0F2FE',
    fontSize: 12,
    fontWeight: '700',
  },
  localPip: {
    position: 'absolute',
    right: 12,
    bottom: 12,
    width: 108,
    height: 148,
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: '#38BDF8',
    backgroundColor: '#020617',
  },
  controlsBar: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 22,
    paddingVertical: 14,
  },
  ctrlBtn: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: '#1E293B',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  ctrlBtnActive: {
    backgroundColor: '#475569',
  },
  endCallBtn: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: '#DC2626',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  ctrlLabel: {
    color: '#FFFFFF',
    fontSize: 10.5,
    fontWeight: '700',
  },
  nativeBridgeWrap: {
    flex: 1,
    paddingHorizontal: 12,
    gap: 10,
  },
  nativeHeaderInfo: {
    alignItems: 'center',
    gap: 2,
  },
  nativePeer: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '800',
  },
  nativeTimer: {
    color: '#38BDF8',
    fontSize: 13.5,
    fontWeight: '700',
  },
  webViewBox: {
    flex: 1,
    borderRadius: 16,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#1E293B',
    backgroundColor: '#020617',
  },
  wvLoading: {
    flex: 1,
    backgroundColor: '#020617',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  wvLoadingText: {
    color: '#CBD5E1',
    fontSize: 13,
    fontWeight: '600',
  },
  nativeFooter: {
    paddingTop: 4,
  },
  endCallWideBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#DC2626',
    paddingVertical: 14,
    borderRadius: 14,
  },
  endCallWideText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
  },
});
