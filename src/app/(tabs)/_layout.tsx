import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router, Tabs } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { tokens } from '@/theme/tokens';

type TabBarItemProps = {
  label: string;
  focused: boolean;
  index: number;
  hoverIndex: number | null;
  iconName: React.ComponentProps<typeof Ionicons>['name'];
  iconFocusedName: React.ComponentProps<typeof Ionicons>['name'];
  onPress: () => void;
  onHoverIndexChange: (index: number | null) => void;
};

function TabBarItem({
  label,
  focused,
  index,
  hoverIndex,
  iconName,
  iconFocusedName,
  onPress,
  onHoverIndexChange,
}: TabBarItemProps) {
  const [pressed, setPressed] = useState(false);
  const hovered = hoverIndex === index;
  const distance = hoverIndex === null ? 2 : Math.abs(index - hoverIndex);
  const scale = useSharedValue(focused ? 1.06 : 1);
  const itemTranslate = useSharedValue(0);
  const activeOpacity = useSharedValue(focused ? 1 : 0);
  const labelOpacity = useSharedValue(focused || hovered ? 1 : 0);
  const labelTranslate = useSharedValue(focused || hovered ? 0 : 4);

  useEffect(() => {
    const targetScale = hovered
      ? 1.18
      : distance === 1
        ? 1.08
        : focused
          ? 1.06
          : 1;
    scale.value = withSpring(pressed ? targetScale * 0.94 : targetScale, {
      mass: 0.28,
      stiffness: 260,
      damping: 17,
    });
    itemTranslate.value = withSpring(
      hovered ? -7 : distance === 1 ? -3 : 0,
      {
        mass: 0.28,
        stiffness: 260,
        damping: 17,
      }
    );
    activeOpacity.value = withTiming(focused ? 1 : 0, { duration: 220 });
  }, [activeOpacity, distance, focused, hovered, itemTranslate, pressed, scale]);

  useEffect(() => {
    const visible = focused || hovered;
    labelOpacity.value = withTiming(visible ? 1 : 0, { duration: 160 });
    labelTranslate.value = withSpring(visible ? 0 : 4, {
      mass: 0.3,
      stiffness: 220,
      damping: 18,
    });
  }, [focused, hovered, labelOpacity, labelTranslate]);

  const iconAnimatedStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: itemTranslate.value },
      { scale: scale.value },
    ],
  }));

  const activeAnimatedStyle = useAnimatedStyle(() => ({
    opacity: activeOpacity.value,
  }));

  const labelAnimatedStyle = useAnimatedStyle(() => ({
    opacity: labelOpacity.value,
    transform: [{ translateY: labelTranslate.value }],
  }));

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: focused }}
      onPress={onPress}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      onHoverIn={() => onHoverIndexChange(index)}
      onHoverOut={() => onHoverIndexChange(null)}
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
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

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
          <View style={styles.tabBar}>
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
                  hoverIndex={hoverIndex}
                  iconName={tabIcons.icon}
                  iconFocusedName={tabIcons.focusedIcon}
                  onPress={onPress}
                  onHoverIndexChange={setHoverIndex}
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
