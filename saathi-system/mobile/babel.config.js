module.exports = function(api) {
  api.cache(true);
  return {
    presets: ['babel-preset-expo'],
    plugins: [
      // module-resolver for @/ alias
      [
        'module-resolver',
        {
          root: ['./'],
          alias: { '@': './src' },
        },
      ],
      // Must be listed last per react-native-reanimated docs
      'react-native-reanimated/plugin',
    ],
  };
};
