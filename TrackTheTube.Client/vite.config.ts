import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
	plugins: [react()],
	build: {
		chunkSizeWarningLimit: 1200,
		rollupOptions: {
			output: {
				// Split the two big rendering libraries so they download in parallel and cache independently.
				manualChunks: {
					maplibre: ['maplibre-gl'],
					deck: ['@deck.gl/core', '@deck.gl/layers', '@deck.gl/mapbox'],
				},
			},
		},
	},
});
