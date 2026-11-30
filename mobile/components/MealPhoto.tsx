import { useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import type { PhotoUrlResponse } from "@fitlogr/shared";
import { OfflineError, api } from "../services/api";
import { useStore } from "../services/store";
import { colors } from "../theme";

const cache = new Map<string, { url: string; expiresAt: number }>();

/**
 * Shows a meal photo from this phone first (the compressed file, then the library asset).
 * A remote URL is only the last fallback, for meals saved by an older build.
 */
export function MealPhoto({
  photoId,
  size = 74,
  height,
  radius = 16,
  detailed = false,
}: {
  photoId?: string | null;
  size?: number;
  height?: number;
  radius?: number;
  detailed?: boolean;
}) {
  const lookup = useStore().localMealPhoto;
  const [url, setUrl] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [phoneCopy, setPhoneCopy] = useState(false);

  useEffect(() => {
    if (!photoId) return;
    let cancelled = false;
    setUrl(null);
    setFailed(false);
    setNote(null);
    setPhoneCopy(false);

    async function showRemote(id: string) {
      const cached = cache.get(id);
      if (cached && cached.expiresAt > Date.now()) {
        if (!cancelled) {
          setPhoneCopy(false);
          setUrl(cached.url);
          setFailed(false);
          setNote(null);
        }
        return;
      }
      try {
        const body = await api.send<PhotoUrlResponse>("GET", `/photos/${id}/url`);
        if (cancelled) return;
        if (body.status === "ok" && body.url) {
          const expiresAt = body.expires_at ? Date.parse(body.expires_at) : Date.now() + 20 * 60 * 1000;
          cache.set(id, { url: body.url, expiresAt });
          setPhoneCopy(false);
          setUrl(body.url);
          setFailed(false);
          setNote(null);
          return;
        }
        setUrl(null);
        setFailed(true);
        setNote("Photo unavailable");
      } catch (error) {
        if (cancelled) return;
        setUrl(null);
        setFailed(true);
        setNote(error instanceof OfflineError ? "Photo unavailable offline" : "Photo unavailable");
      }
    }

    lookup(photoId).then((local) => {
      if (cancelled) return;
      const onPhone = local?.thumbUri ?? local?.fileUri ?? local?.libraryId ?? null;
      if (onPhone) {
        setPhoneCopy(true);
        setUrl(onPhone);
        return;
      }
      void showRemote(photoId);
    });

    return () => {
      cancelled = true;
    };
  }, [photoId, lookup]);

  return (
    <View>
      <View style={[styles.frame, { width: size, height: height ?? size, borderRadius: radius }]}>
        {url && !failed ? (
          <Image
            source={{ uri: url }}
            style={styles.image}
            contentFit="cover"
            onError={() => {
              if (phoneCopy && photoId) {
                setPhoneCopy(false);
                setUrl(null);
                const cached = cache.get(photoId);
                if (cached && cached.expiresAt > Date.now()) {
                  setUrl(cached.url);
                  return;
                }
                api
                  .send<PhotoUrlResponse>("GET", `/photos/${photoId}/url`)
                  .then((body) => {
                    if (body.status === "ok" && body.url) {
                      const expiresAt = body.expires_at ? Date.parse(body.expires_at) : Date.now() + 20 * 60 * 1000;
                      cache.set(photoId, { url: body.url, expiresAt });
                      setUrl(body.url);
                      setFailed(false);
                      setNote(null);
                      return;
                    }
                    setFailed(true);
                    setNote("Photo unavailable");
                  })
                  .catch((error: unknown) => {
                    setFailed(true);
                    setNote(error instanceof OfflineError ? "Photo unavailable offline" : "Photo unavailable");
                  });
                return;
              }
              setFailed(true);
              setNote((current) => current ?? "Photo unavailable");
            }}
          />
        ) : (
          <Ionicons name="image-outline" size={Math.round(size * 0.38)} color={colors.faint} />
        )}
      </View>
      {detailed && note ? <Text style={styles.note}>{note}</Text> : null}
    </View>
  );
}

/** Log thumbnail with a light card edge behind it when the meal has more than one photo. */
export function MealPhotoStack({ photoId, count }: { photoId: string; count: number }) {
  const stacked = count > 1;
  return (
    <View style={[styles.stack, stacked && styles.stackRoom]}>
      {stacked ? <View style={[styles.layer, styles.layerBack]} /> : null}
      {stacked ? <View style={[styles.layer, styles.layerMid]} /> : null}
      <MealPhoto photoId={photoId} />
    </View>
  );
}

/** Swipe left and right through every photo on one meal. A single photo does not use this. */
export function MealPhotoGallery({ photoIds }: { photoIds: readonly string[] }) {
  const { width: windowWidth } = useWindowDimensions();
  const pageWidth = Math.max(240, windowWidth - 32);
  const [page, setPage] = useState(0);
  const safePage = Math.min(page, Math.max(0, photoIds.length - 1));
  return (
    <View style={styles.gallery}>
      <ScrollView
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onMomentumScrollEnd={(event) => {
          const next = Math.round(event.nativeEvent.contentOffset.x / pageWidth);
          setPage(Math.min(Math.max(next, 0), photoIds.length - 1));
        }}
      >
        {photoIds.map((id) => (
          <View key={id} style={{ width: pageWidth }}>
            <MealPhoto photoId={id} size={pageWidth} height={240} radius={18} />
          </View>
        ))}
      </ScrollView>
      <View style={styles.pager}>
        {photoIds.map((id, index) => (
          <View key={id} style={[styles.dot, index === safePage && styles.dotOn]} />
        ))}
        <Text style={styles.pagerText}>
          {safePage + 1} / {photoIds.length}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { backgroundColor: "#222428", alignItems: "center", justifyContent: "center", overflow: "hidden" },
  image: { width: "100%", height: "100%" },
  note: { color: colors.muted, marginTop: 8, fontSize: 13 },
  stack: { width: 74, height: 74 },
  stackRoom: { width: 84, height: 84 },
  layer: {
    position: "absolute",
    width: 74,
    height: 74,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.45)",
    backgroundColor: "rgba(255,255,255,0.06)",
  },
  layerBack: { top: 8, left: 8 },
  layerMid: { top: 4, left: 4 },
  gallery: { marginTop: 16 },
  pager: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, marginTop: 10 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: "#3A3E44" },
  dotOn: { backgroundColor: colors.text },
  pagerText: { color: colors.muted, fontSize: 12, marginLeft: 6, fontVariant: ["tabular-nums"] },
});
