import { Image, StyleSheet } from 'react-native';

export const orihimeAvatar = require('../../../assets/orihimeai-avatar.png');

export function OrihimeAvatar(): React.JSX.Element {
  return <Image accessibilityLabel="OrihimeAI" source={orihimeAvatar} style={styles.avatar} />;
}

const styles = StyleSheet.create({ avatar: { borderRadius: 20, height: 40, width: 40 } });
