import React, { useEffect, useRef, useState } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type PointerEvent,
  type ViewStyle,
} from 'react-native';
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router, Tabs } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { tokens } from '@/theme/tokens';

type TabBarItemProps = {
  label: string;
  focused: boolean;
  index: number;
  hoverPosition: SharedValue<number>;
  dockStrength: SharedValue<number>;
  iconName: React.ComponentProps<typeof Ionicons>['name'];
  iconFocusedName: React.ComponentProps<typeof Ionicons>['name'];
  onPress: () => void;
};

function TabBarItem({
  label,
  focused,
  index,
  hoverPosition,
  dockStrength,
  iconName,
  iconFocusedName,
  onPress,
}: TabBarItemProps) {
  const [pressed, setPressed] = useState(false);
  const pressStartX = useRef(0);
  const movedDuringPress = useRef(false);
  const pressScale = useSharedValue(1);
  const activeOpacity = useSharedValue(focused ? 1 : 0);

  useEffect(() => {
    pressScale.value = withSpring(pressed ? 0.94 : 1, {
      mass: 0.28,
      stiffness: 260,
      damping: 17,
    });
    activeOpacity.value = withTiming(focused ? 1 : 0, { duration: 220 });
  }, [activeOpacity, focused, pressScale, pressed]);

  const iconAnimatedStyle = useAnimatedStyle(() => {
    const distance = Math.abs(index - hoverPosition.value);
    const influence =
      interpolate(distance, [0, 1, 2], [1, 0.5, 0], Extrapolation.CLAMP) *
      dockStrength.value;
    const baseScale = focused ? 1.06 : 1;
    const hoverScale = baseScale + (1.18 - baseScale) * influence;
    const translateY =
      interpolate(distance, [0, 1, 2], [-7, -3, 0], Extrapolation.CLAMP) *
      dockStrength.value;

    return {
      transform: [
        { translateY },
        { scale: hoverScale * pressScale.value },
      ],
    };
  });

  const activeAnimatedStyle = useAnimatedStyle(() => ({
    opacity: activeOpacity.value,
  }));

  const labelAnimatedStyle = useAnimatedStyle(() => {
    const distance = Math.abs(index - hoverPosition.value);
    const hoverOpacity =
      interpolate(distance, [0, 0.8, 1.4], [1, 0.8, 0], Extrapolation.CLAMP) *
      dockStrength.value;

    return {
      opacity: Math.max(focused ? 1 : 0, hoverOpacity),
      transform: [
        {
          translateY: focused
            ? 0
            : interpolate(distance, [0, 1.4], [0, 4], Extrapolation.CLAMP) *
              dockStrength.value,
        },
      ],
    };
  });

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: focused }}
      onPress={() => {
        const shouldNavigate = !movedDuringPress.current;
        movedDuringPress.current = false;
        if (shouldNavigate) onPress();
      }}
      onPressIn={(event) => {
        pressStartX.current = event.nativeEvent.pageX;
        movedDuringPress.current = false;
        setPressed(true);
      }}
      onPressMove={(event) => {
        if (Math.abs(event.nativeEvent.pageX - pressStartX.current) > 8) {
          movedDuringPress.current = true;
        }
      }}
      onPressOut={() => setPressed(false)}
      style={styles.tabItemPressable}
    >
      <Animated.View
        pointerEvents="none"
        style={[styles.tabLabel, labelAnimatedStyle]}
      >
        <Text style={styles.tabLabelText}>{label}</Text>
      </Animated.View>

      <Animated.View style={[styles.tabItem, iconAnimatedStyle]}>
        <Animated.View
          pointerEvents="none"
          style={[styles.activePill, activeAnimatedStyle]}
        />
        <Ionicons
          name={focused ? iconFocusedName : iconName}
          size={23}
          color={focused ? tokens.color.primaryText : tokens.color.textMuted}
        />
      </Animated.View>
    </Pressable>
  );
}

export default function TabsLayout() {
  const insets = useSafeAreaInsets();
  const tabBarRef = useRef<React.ComponentRef<typeof View>>(null);
  const activePointerId = useRef<number | null>(null);
  const dockEngaged = useRef(false);
  const hoverPosition = useSharedValue(-10);
  const dockStrength = useSharedValue(0);
  const tabBarLeft = useSharedValue(0);
  const tabBarWidth = useSharedValue(0);

  const updateDockPointer = (event: PointerEvent) => {
    const { pointerId, pointerType, clientX, isPrimary } = event.nativeEvent;
    if (!isPrimary) return;
    const isSupportedPointer =
      pointerType === 'mouse' || pointerType === 'pen' || pointerType === 'touch';

    if (!isSupportedPointer) return;
    if (activePointerId.current !== null && activePointerId.current !== pointerId) {
      return;
    }
    if (pointerType === 'touch' && activePointerId.current !== pointerId) return;
    if (tabBarWidth.value <= 0) return;

    const centerInset = 8 + (tabBarWidth.value - 16) / 8;
    const centerSpan = tabBarWidth.value - centerInset * 2;
    hoverPosition.value =
      ((clientX - tabBarLeft.value - centerInset) / centerSpan) * 3;
    if (!dockEngaged.current) {
      dockEngaged.current = true;
      dockStrength.value = withSpring(1, {
        mass: 0.28,
        stiffness: 260,
        damping: 17,
      });
    }
  };

  const resetDockPointer = () => {
    dockEngaged.current = false;
    dockStrength.value = withSpring(0, {
      mass: 0.28,
      stiffness: 260,
      damping: 17,
    });
  };

  const handleTabBarLayout = (event: LayoutChangeEvent) => {
    tabBarWidth.value = event.nativeEvent.layout.width;
    tabBarRef.current?.measureInWindow((x) => {
      tabBarLeft.value = x;
    });
  };

  const handlePointerDown = (event: PointerEvent) => {
    const { pointerId, pointerType, isPrimary } = event.nativeEvent;
    if (!isPrimary) return;
    if (pointerType === 'touch' || pointerType === 'pen') {
      activePointerId.current = pointerId;
    }
    updateDockPointer(event);
  };

  const handlePointerUp = (event: PointerEvent) => {
    if (!event.nativeEvent.isPrimary) return;
    if (activePointerId.current === event.nativeEvent.pointerId) {
      activePointerId.current = null;
      resetDockPointer();
    }
  };

  const handlePointerCancel = (event: PointerEvent) => {
    if (!event.nativeEvent.isPrimary) return;
    if (activePointerId.current === event.nativeEvent.pointerId) {
      activePointerId.current = null;
    }
    resetDockPointer();
  };

  const handlePointerLeave = () => {
    if (activePointerId.current === null) resetDockPointer();
  };

  return (
    <Tabs
      screenOptions={{
        headerShown: true,
        headerStyle: {
          backgroundColor: tokens.color.surface,
          shadowColor: 'transparent',
          elevation: 0,
          borderBottomWidth: 1,
          borderBottomColor: tokens.color.border,
        },
        headerTitleStyle: {
          fontFamily: 'GoogleSansFlex_600SemiBold',
          fontSize: 18,
          color: tokens.color.text,
        },
        animation: 'fade',
        sceneStyle: {
          backgroundColor: tokens.color.bg,
          paddingBottom: 72,
        },
        tabBarShowLabel: false,
        tabBarStyle: {
          display: 'none',
        },
      }}
      tabBar={(props) => (
        <View
          style={[
            styles.tabBarContainer,
            { bottom: Math.max(8, insets.bottom + 4) },
          ]}
          pointerEvents="box-none"
        >
          <View
            ref={tabBarRef}
            onLayout={handleTabBarLayout}
            onPointerDown={handlePointerDown}
            onPointerMove={updateDockPointer}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
            onPointerLeave={handlePointerLeave}
            style={[styles.tabBar, webTouchActionStyle]}
          >
            {props.state.routes.map((route, index) => {
              const { options } = props.descriptors[route.key];
              const focused = props.state.index === index;
              const icons: Record<
                string,
                {
                  icon: React.ComponentProps<typeof Ionicons>['name'];
                  focusedIcon: React.ComponentProps<typeof Ionicons>['name'];
                }
              > = {
                index: { icon: 'folder-outline', focusedIcon: 'folder' },
                inbox: {
                  icon: 'file-tray-full-outline',
                  focusedIcon: 'file-tray-full',
                },
                history: { icon: 'time-outline', focusedIcon: 'time' },
                storage: { icon: 'cloud-outline', focusedIcon: 'cloud' },
              };
              const tabIcons = icons[route.name] ?? {
                icon: 'ellipse-outline',
                focusedIcon: 'ellipse',
              };

              const onPress = () => {
                if (focused) return;
                if (route.name === 'index') router.navigate('/');
                if (route.name === 'inbox') router.navigate('/inbox');
                if (route.name === 'history') router.navigate('/history');
                if (route.name === 'storage') router.navigate('/storage');
              };

              return (
                <TabBarItem
                  key={route.key}
                  label={(options.title as string) ?? route.name}
                  focused={focused}
                  index={index}
                  hoverPosition={hoverPosition}
                  dockStrength={dockStrength}
                  iconName={tabIcons.icon}
                  iconFocusedName={tabIcons.focusedIcon}
                  onPress={onPress}
                />
              );
            })}
          </View>
        </View>
      )}>
      <Tabs.Screen
        name="index"
        options={{
          title: 'Home',
          headerTitle: 'Photo De Jaldi',
          tabBarAccessibilityLabel: 'Home',
          tabBarIcon: ({ color, size, focused }) => (
            <Ionicons
              name={focused ? 'folder' : 'folder-outline'}
              size={size}
              color={color as string}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="inbox"
        options={{
          title: 'Inbox',
          headerTitle: 'Shared Inbox',
          tabBarAccessibilityLabel: 'Inbox',
          tabBarIcon: ({ color, size, focused }) => (
            <Ionicons
              name={focused ? 'file-tray-full' : 'file-tray-full-outline'}
              size={size}
              color={color as string}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="history"
        options={{
          title: 'History',
          headerTitle: 'History',
          tabBarAccessibilityLabel: 'History',
          tabBarIcon: ({ color, size, focused }) => (
            <Ionicons
              name={focused ? 'time' : 'time-outline'}
              size={size}
              color={color as string}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="storage"
        options={{
          title: 'Storage',
          headerTitle: 'Storage',
          tabBarAccessibilityLabel: 'Storage',
          tabBarIcon: ({ color, size, focused }) => (
            <Ionicons
              name={focused ? 'cloud' : 'cloud-outline'}
              size={size}
              color={color as string}
            />
          ),
        }}
      />
    </Tabs>
  );
}

const webTouchActionStyle: ViewStyle & { touchAction?: 'pan-y' } =
  Platform.OS === 'web' ? { touchAction: 'pan-y' } : {};

const styles = StyleSheet.create({
  tabBarContainer: {
    position: 'absolute',
    left: 16,
    right: 16,
    height: 64,
    zIndex: 100,
  },
  tabBar: {
    height: 64,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingHorizontal: 8,
    borderRadius: tokens.radius.pill,
    borderWidth: 1,
    borderColor: tokens.color.border,
    backgroundColor: tokens.color.surfaceRaised,
    overflow: 'visible',
    elevation: 10,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.24,
    shadowRadius: 16,
  },
  tabItemPressable: {
    position: 'relative',
    width: 76,
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabItem: {
    width: 52,
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
  },
  activePill: {
    position: 'absolute',
    width: 52,
    height: 52,
    borderRadius: 18,
    backgroundColor: tokens.color.primarySoft,
  },
  tabLabel: {
    position: 'absolute',
    left: 2,
    right: 2,
    top: -24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabLabelText: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: tokens.color.border,
    overflow: 'hidden',
    backgroundColor: tokens.color.surfaceRaised,
    color: tokens.color.text,
    fontFamily: 'GoogleSansFlex_500Medium',
    fontSize: 11,
  },
});
