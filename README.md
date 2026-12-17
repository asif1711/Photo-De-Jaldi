#Web App Deployment

//From project root
npm expo export --platform web

//From sub directory /worker
npm wrangler deploy

//From sub directory /web-hosting
npm wrangler build
npm wrangler deploy