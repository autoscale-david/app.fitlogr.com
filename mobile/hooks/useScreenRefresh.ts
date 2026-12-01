import { createElement, useCallback, useEffect, useRef, useState } from "react";
import { RefreshControl } from "react-native";
import { useFocusEffect } from "expo-router";
import { performPullRefresh } from "../services/refresh";
import { onPullRefresh, onScreenFocus } from "../services/refreshRuntime";
import { useStore } from "../services/store";

/**
 * Focus reloads this screen and starts a quick photo scan (throttled).
 * Pull-to-refresh forces a new scan plus health/account status, and lets go of the spinner on a timeout.
 */
export function useScreenRefresh(reload?: () => void | Promise<void>) {
  const store = useStore();
  const storeRef = useRef(store);
  storeRef.current = store;
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  const [refreshing, setRefreshing] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useFocusEffect(
    useCallback(() => {
      storeRef.current.notifyChange();
      void Promise.resolve(reloadRef.current?.()).catch(() => undefined);
      void onScreenFocus().catch(() => undefined);
    }, []),
  );

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    void performPullRefresh({
      notifyChange: () => storeRef.current.notifyChange(),
      pull: () => onPullRefresh(),
      reload: () => reloadRef.current?.(),
    }).finally(() => {
      if (mounted.current) setRefreshing(false);
    });
  }, []);

  const refreshControl = createElement(RefreshControl, {
    refreshing,
    onRefresh,
    tintColor: "#10B981",
    colors: ["#10B981"],
    progressBackgroundColor: "#17191B",
  });

  return { refreshing, onRefresh, refreshControl };
}
