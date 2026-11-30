import { memo, useEffect, useRef, useState } from "react";
import { Platform, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import { colors } from "../theme";
import {
  forgetResolvedUri,
  mealPhotoCacheKey,
  samePhotoUrls,
  stablePhotoUrls,
  synchronousMealPhotoUri,
  type DisplayPhoto,
  type PhotoQuery,
} from "../services/photos/displayUri";
import { currentDocumentDirectory, resolveMealPhotoForView, storedFileExists } from "../services/photos/resolveDisplay";

interface MealPhotoProps {
  photoId?: string | null;
  photoUrls?: readonly string[] | null;
  mealId?: string | null;
  /** Library id for a photo that has no server id yet, so its display cache stays its own. */
  assetId?: string | null;
  localDate?: string | null;
  eatenAt?: string | null;
  size?: number;
  height?: number;
  radius?: number;
  detailed?: boolean;
}

function framePhoto(query: PhotoQuery): DisplayPhoto | null {
  return synchronousMealPhotoUri({
    ...query,
    documentDirectory: currentDocumentDirectory(),
    exists: storedFileExists,
  });
}

function urlsFor(ids: readonly string[], urls: readonly string[] | null | undefined, photoId: string): string[] {
  const index = ids.indexOf(photoId);
  const url = index >= 0 ? urls?.[index] : undefined;
  return url ? [url] : [];
}

function useStablePhotoUrls(urls: readonly string[] | null | undefined): readonly string[] {
  const ref = useRef<readonly string[]>(urls ?? []);
  const stable = stablePhotoUrls(ref.current, urls);
  ref.current = stable;
  return stable;
}

function MealPhotoView({
  photoId,
  photoUrls,
  mealId,
  assetId,
  localDate,
  eatenAt,
  size = 74,
  height,
  radius = 16,
  detailed = false,
}: MealPhotoProps) {
  const urls = useStablePhotoUrls(photoUrls);
  const key = mealPhotoCacheKey({ photoId, mealId, assetId });
  const urlKey = urls.join("\0");
  const [shown, setShown] = useState(() => ({ key, photo: framePhoto({ photoId, mealId, assetId, photoUrls: urls }) }));
  const [failed, setFailed] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const didFallback = useRef(false);

  if (shown.key !== key) {
    didFallback.current = false;
    setFailed(false);
    setNote(null);
    setShown({ key, photo: framePhoto({ photoId, mealId, assetId, photoUrls: urls }) });
  }

  useEffect(() => {
    const query: PhotoQuery = { photoId, mealId, assetId, localDate, eatenAt, photoUrls: urls };
    const ready = framePhoto(query);
    if (ready) {
      setFailed(false);
      setNote(null);
      setShown((current) => (current.key === key && current.photo?.uri === ready.uri ? current : { key, photo: ready }));
      return;
    }
    let cancelled = false;
    void resolveMealPhotoForView(query).then((result) => {
      if (cancelled) return;
      if (result.photo) {
        setFailed(false);
        setNote(null);
        setShown({ key, photo: result.photo });
        return;
      }
      setShown({ key, photo: null });
      setFailed(true);
      setNote(result.note ?? "Photo unavailable");
    });
    return () => {
      cancelled = true;
    };
  }, [key, urlKey, localDate, eatenAt, photoId, mealId, assetId, urls]);

  function onImageError() {
    const uri = shown.photo?.uri;
    if (!uri || didFallback.current) {
      setFailed(true);
      setNote((current) => current ?? "Photo unavailable");
      return;
    }
    didFallback.current = true;
    forgetResolvedUri(key);
    void resolveMealPhotoForView({ photoId, mealId, assetId, localDate, eatenAt, photoUrls: urls, reject: [uri] }).then((result) => {
      if (result.photo && result.photo.uri !== uri) {
        setFailed(false);
        setNote(null);
        setShown({ key, photo: result.photo });
        return;
      }
      setFailed(true);
      setNote(result.note ?? "Photo unavailable");
    });
  }

  const photo = shown.key === key ? shown.photo : null;
  return (
    <View>
      <View style={[styles.frame, { width: size, height: height ?? size, borderRadius: radius }]}>
        {photo && !failed ? (
          <Image
            source={photo.headers ? { uri: photo.uri, headers: photo.headers } : { uri: photo.uri }}
            style={styles.image}
            contentFit="cover"
            transition={0}
            {...(Platform.OS === "android" ? { fadeDuration: 0 } : {})}
            onError={onImageError}
          />
        ) : (
          <Ionicons name="image-outline" size={Math.round(size * 0.38)} color={colors.faint} />
        )}
      </View>
      {detailed && note ? <Text style={styles.note}>{note}</Text> : null}
    </View>
  );
}

function sameMealPhoto(left: MealPhotoProps, right: MealPhotoProps): boolean {
  return (
    left.photoId === right.photoId &&
    left.mealId === right.mealId &&
    left.assetId === right.assetId &&
    left.localDate === right.localDate &&
    left.eatenAt === right.eatenAt &&
    left.size === right.size &&
    left.height === right.height &&
    left.radius === right.radius &&
    left.detailed === right.detailed &&
    samePhotoUrls(left.photoUrls, right.photoUrls)
  );
}

/**
 * Meal photo for the log and the meal screen.
 * The URI is taken from the in-memory cache on the first render. A dead file falls through once
 * to the photo library, then to the server.
 */
export const MealPhoto = memo(MealPhotoView, sameMealPhoto);

/** Log thumbnail with a light card edge behind it when the meal has more than one photo. */
export function MealPhotoStack({
  photoId,
  count,
  photoUrls,
  mealId,
  localDate,
  eatenAt,
}: {
  photoId: string;
  count: number;
  photoUrls?: readonly string[] | null;
  mealId?: string | null;
  localDate?: string | null;
  eatenAt?: string | null;
}) {
  const stacked = count > 1;
  return (
    <View style={[styles.stack, stacked && styles.stackRoom]}>
      {stacked ? <View style={[styles.layer, styles.layerBack]} /> : null}
      {stacked ? <View style={[styles.layer, styles.layerMid]} /> : null}
      <MealPhoto photoId={photoId} photoUrls={photoUrls} mealId={mealId} localDate={localDate} eatenAt={eatenAt} />
    </View>
  );
}

/** Swipe left and right through every photo on one meal. A single photo does not use this. */
export function MealPhotoGallery({
  photoIds,
  photoUrls,
  mealId,
  localDate,
  eatenAt,
}: {
  photoIds: readonly string[];
  photoUrls?: readonly string[] | null;
  mealId?: string | null;
  localDate?: string | null;
  eatenAt?: string | null;
}) {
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
            <MealPhoto
              photoId={id}
              photoUrls={urlsFor(photoIds, photoUrls, id)}
              mealId={mealId}
              localDate={localDate}
              eatenAt={eatenAt}
              size={pageWidth}
              height={240}
              radius={18}
            />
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
