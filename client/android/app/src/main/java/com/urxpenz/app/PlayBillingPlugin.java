package com.urxpenz.app;

import android.app.Activity;
import androidx.annotation.NonNull;
import com.android.billingclient.api.AcknowledgePurchaseParams;
import com.android.billingclient.api.BillingClient;
import com.android.billingclient.api.BillingClientStateListener;
import com.android.billingclient.api.BillingFlowParams;
import com.android.billingclient.api.BillingResult;
import com.android.billingclient.api.PendingPurchasesParams;
import com.android.billingclient.api.ProductDetails;
import com.android.billingclient.api.Purchase;
import com.android.billingclient.api.PurchasesUpdatedListener;
import com.android.billingclient.api.QueryProductDetailsParams;
import com.android.billingclient.api.QueryPurchasesParams;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.Collections;
import java.util.List;

@CapacitorPlugin(name = "PlayBilling")
public class PlayBillingPlugin extends Plugin implements PurchasesUpdatedListener {
    private BillingClient billingClient;
    private PluginCall pendingPurchaseCall;
    private String pendingProductId;
    private String pendingAppliedOfferId;
    private String pendingFormattedPrice;

    private synchronized void ensureConnected(Runnable onReady, java.util.function.Consumer<String> onError) {
        if (billingClient == null) {
            billingClient = BillingClient.newBuilder(getContext())
                .setListener(this)
                .enablePendingPurchases(
                    PendingPurchasesParams.newBuilder()
                        .enableOneTimeProducts()
                        .enablePrepaidPlans()
                        .build()
                )
                .enableAutoServiceReconnection()
                .build();
        }

        if (billingClient.isReady()) {
            onReady.run();
            return;
        }

        billingClient.startConnection(new BillingClientStateListener() {
            @Override
            public void onBillingSetupFinished(@NonNull BillingResult result) {
                if (result.getResponseCode() == BillingClient.BillingResponseCode.OK) {
                    onReady.run();
                } else if (onError != null) {
                    onError.accept("Google Play Billing unavailable: " + result.getDebugMessage());
                }
            }

            @Override
            public void onBillingServiceDisconnected() {
                // Next call will reconnect automatically via ensureConnected
            }
        });
    }

    @PluginMethod
    public void purchaseSubscription(PluginCall call) {
        String productId = call.getString("productId");
        String requestedOfferId = call.getString("offerId");
        if (productId == null || productId.trim().isEmpty()) {
            call.reject("Missing productId");
            return;
        }

        if (pendingPurchaseCall != null) {
            call.reject("Another purchase is already in progress.");
            return;
        }

        Activity activity = getActivity();
        if (activity == null) {
            call.reject("Activity unavailable");
            return;
        }

        pendingPurchaseCall = call;
        pendingProductId = productId.trim();
        pendingAppliedOfferId = null;
        pendingFormattedPrice = null;
        final String targetOfferId = (requestedOfferId != null && !requestedOfferId.trim().isEmpty())
            ? requestedOfferId.trim()
            : null;

        ensureConnected(() -> {
            QueryProductDetailsParams.Product product = QueryProductDetailsParams.Product.newBuilder()
                .setProductId(pendingProductId)
                .setProductType(BillingClient.ProductType.SUBS)
                .build();

            QueryProductDetailsParams params = QueryProductDetailsParams.newBuilder()
                .setProductList(Collections.singletonList(product))
                .build();

            billingClient.queryProductDetailsAsync(params, (billingResult, queryProductDetailsResult) -> {
                List<ProductDetails> productDetailsList = queryProductDetailsResult != null
                    ? queryProductDetailsResult.getProductDetailsList()
                    : null;
                if (billingResult.getResponseCode() != BillingClient.BillingResponseCode.OK
                        || productDetailsList == null
                        || productDetailsList.isEmpty()) {
                    clearPendingCallAndReject(
                        "Subscription product '" + pendingProductId + "' is not yet active in Google Play Console. ("
                            + billingResult.getDebugMessage() + ")"
                    );
                    return;
                }

                ProductDetails details = productDetailsList.get(0);
                List<ProductDetails.SubscriptionOfferDetails> offers = details.getSubscriptionOfferDetails();
                if (offers == null || offers.isEmpty()) {
                    clearPendingCallAndReject("No active base plan offer found for " + pendingProductId);
                    return;
                }

                ProductDetails.SubscriptionOfferDetails selectedOffer = null;
                if (targetOfferId != null) {
                    for (ProductDetails.SubscriptionOfferDetails offer : offers) {
                        if (offer.getOfferId() != null && targetOfferId.equalsIgnoreCase(offer.getOfferId().trim())) {
                            selectedOffer = offer;
                            break;
                        }
                    }
                }
                if (selectedOffer == null) {
                    for (ProductDetails.SubscriptionOfferDetails offer : offers) {
                        if (offer.getOfferId() == null || offer.getOfferId().isEmpty()) {
                            selectedOffer = offer;
                            break;
                        }
                    }
                    if (selectedOffer == null) {
                        selectedOffer = offers.get(0);
                    }
                }

                pendingAppliedOfferId = selectedOffer.getOfferId();
                if (selectedOffer.getPricingPhases() != null
                        && selectedOffer.getPricingPhases().getPricingPhaseList() != null
                        && !selectedOffer.getPricingPhases().getPricingPhaseList().isEmpty()) {
                    pendingFormattedPrice = selectedOffer.getPricingPhases().getPricingPhaseList().get(0).getFormattedPrice();
                }

                String offerToken = selectedOffer.getOfferToken();
                BillingFlowParams.ProductDetailsParams productDetailsParams =
                    BillingFlowParams.ProductDetailsParams.newBuilder()
                        .setProductDetails(details)
                        .setOfferToken(offerToken)
                        .build();

                BillingFlowParams flowParams = BillingFlowParams.newBuilder()
                    .setProductDetailsParamsList(Collections.singletonList(productDetailsParams))
                    .build();

                activity.runOnUiThread(() -> {
                    BillingResult launchResult = billingClient.launchBillingFlow(activity, flowParams);
                    if (launchResult.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                        clearPendingCallAndReject("Could not open Google Play checkout: " + launchResult.getDebugMessage());
                    }
                });
            });
        }, this::clearPendingCallAndReject);
    }

    @PluginMethod
    public void queryPurchases(PluginCall call) {
        ensureConnected(() -> {
            QueryPurchasesParams params = QueryPurchasesParams.newBuilder()
                .setProductType(BillingClient.ProductType.SUBS)
                .build();

            billingClient.queryPurchasesAsync(params, (billingResult, purchasesList) -> {
                if (billingResult.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                    call.reject("Failed to query Google Play purchases: " + billingResult.getDebugMessage());
                    return;
                }

                JSArray list = new JSArray();
                if (purchasesList != null) {
                    for (Purchase p : purchasesList) {
                        if (p.getPurchaseState() == Purchase.PurchaseState.PURCHASED) {
                            list.put(toPurchaseJSObject(p));
                        }
                    }
                }
                JSObject res = new JSObject();
                res.put("purchases", list);
                call.resolve(res);
            });
        }, call::reject);
    }

    @Override
    public void onPurchasesUpdated(@NonNull BillingResult billingResult, List<Purchase> purchases) {
        if (pendingPurchaseCall == null) return;

        int code = billingResult.getResponseCode();
        if (code == BillingClient.BillingResponseCode.USER_CANCELED) {
            clearPendingCallAndReject("Purchase cancelled");
            return;
        }
        if (code != BillingClient.BillingResponseCode.OK || purchases == null || purchases.isEmpty()) {
            clearPendingCallAndReject("Google Play Billing failed: " + billingResult.getDebugMessage());
            return;
        }

        Purchase purchase = purchases.get(0);
        if (purchase.getPurchaseState() == Purchase.PurchaseState.PENDING) {
            clearPendingCallAndReject("Payment is pending confirmation in Google Play.");
            return;
        }

        if (purchase.getPurchaseState() != Purchase.PurchaseState.PURCHASED) {
            clearPendingCallAndReject("Purchase was not completed.");
            return;
        }

        if (!purchase.isAcknowledged()) {
            AcknowledgePurchaseParams ackParams = AcknowledgePurchaseParams.newBuilder()
                .setPurchaseToken(purchase.getPurchaseToken())
                .build();
            billingClient.acknowledgePurchase(ackParams, ackResult -> resolvePendingPurchase(purchase));
        } else {
            resolvePendingPurchase(purchase);
        }
    }

    private void resolvePendingPurchase(Purchase purchase) {
        PluginCall call = pendingPurchaseCall;
        JSObject result = toPurchaseJSObject(purchase);
        pendingPurchaseCall = null;
        pendingProductId = null;
        pendingAppliedOfferId = null;
        pendingFormattedPrice = null;
        if (call != null) {
            call.resolve(result);
        }
    }

    private void clearPendingCallAndReject(String message) {
        PluginCall call = pendingPurchaseCall;
        pendingPurchaseCall = null;
        pendingProductId = null;
        pendingAppliedOfferId = null;
        pendingFormattedPrice = null;
        if (call != null) {
            call.reject(message);
        }
    }

    private JSObject toPurchaseJSObject(Purchase p) {
        JSObject obj = new JSObject();
        obj.put("purchaseToken", p.getPurchaseToken());
        obj.put("orderId", p.getOrderId() != null ? p.getOrderId() : "");
        obj.put("packageName", getContext().getPackageName());
        obj.put("purchaseTime", p.getPurchaseTime());
        obj.put("purchaseState", p.getPurchaseState());
        obj.put("appliedOfferId", pendingAppliedOfferId != null ? pendingAppliedOfferId : "");
        obj.put("formattedPrice", pendingFormattedPrice != null ? pendingFormattedPrice : "");
        List<String> products = p.getProducts();
        obj.put("productId", (products != null && !products.isEmpty()) ? products.get(0) : (pendingProductId != null ? pendingProductId : ""));
        return obj;
    }
}
