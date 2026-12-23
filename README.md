#Web App Deployment

//From project root
npx expo export --platform web

//From sub directory /worker
npx wrangler deploy

//From sub directory /web-hosting
npx wrangler build
npx wrangler deploy


//OR JUST RUN THIS ONE LINE CMD
npx expo export --platform web && cd worker && npx wrangler deploy && cd ../web-hosting && npx wrangler deploy && cd ..