import React from 'react';
import { Pressable, Platform, StyleSheet, View } from 'react-native';
import ToolTipMenu from './TooltipMenu';
import { useTheme } from './themes';
import Icon from './Icon';
import QProofGlyph from './icons/QProofGlyph';
import { usesNativeMainnetWallet } from '../blue_modules/qproof/mainnet-build';
import { Action } from './types';

interface HeaderMenuButtonProps {
  onPressMenuItem: (id: string) => void;
  actions?: Action[] | Action[][];
  disabled?: boolean;
  title?: string;
}

const HeaderMenuButton: React.FC<HeaderMenuButtonProps> = ({ onPressMenuItem, actions, disabled, title }) => {
  const { colors } = useTheme();
  const styleProps = Platform.OS === 'android' ? { iconStyle: { transform: [{ rotate: '90deg' }] } } : {};

  const icon = usesNativeMainnetWallet ? <QProofGlyph name="more" color={colors.foregroundColor} size={24} /> :
    <Icon size={22} name="more-horiz" type="material" color={colors.foregroundColor} {...styleProps} />;

  if (!actions || actions.length === 0) {
    return (
      <Pressable
        testID="HeaderMenuButton"
        disabled={disabled}
        android_ripple={{ color: colors.lightButton }}
        hitSlop={8}
        style={({ pressed }) => [styles.buttonCenter, pressed && styles.pressed]}
      >
        {icon}
      </Pressable>
    );
  }

  const menuActions = Array.isArray(actions[0]) ? (actions as Action[][]) : (actions as Action[]);

  return (
    <ToolTipMenu
      testID="HeaderMenuButton"
      disabled={disabled}
      isButton
      shouldOpenOnLongPress={false}
      onPressMenuItem={onPressMenuItem}
      actions={menuActions}
      title={title}
      buttonStyle={styles.buttonCenter}
    >
      {/* The menu host fills the button, so centre the icon inside it or it sits at the top. */}
      <View style={styles.iconBox}>{icon}</View>
    </ToolTipMenu>
  );
};

const styles = StyleSheet.create({
  buttonCenter: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
    paddingVertical: 4,
    minWidth: 44,
    minHeight: 44,
  },
  iconBox: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.5 },
});

export default HeaderMenuButton;
