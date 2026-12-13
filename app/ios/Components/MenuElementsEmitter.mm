#import <BlueWalletSpec/BlueWalletSpec.h>
#import <React/RCTInvalidating.h>
#import <React-RCTAppDelegate/RCTAppDelegate.h>
#import <React/RCTEventEmitter.h>
#import <React/RCTViewManager.h>
#import <React/RCTView.h>
#import "BlueWallet-Swift.h"

@interface MenuElementsEmitter : NativeMenuElementsEmitterSpecBase <NativeMenuElementsEmitterSpec, RCTInvalidating>
@end

// A native material surface for the QProof floating controls. Xcode 16 builds
// use the system chrome material; UIKit handles blur and Reduce Transparency.
@interface QProofGlassSurface : UIView
@property(nonatomic, assign) BOOL dark;
@property(nonatomic, strong) UIVisualEffectView *material;
@end
@implementation QProofGlassSurface
- (instancetype)initWithFrame:(CGRect)frame {
  if ((self = [super initWithFrame:frame])) {
    self.userInteractionEnabled = NO;
    self.clipsToBounds = YES;
    self.material = [[UIVisualEffectView alloc] initWithEffect:[UIBlurEffect effectWithStyle:UIBlurEffectStyleSystemChromeMaterialDark]];
    [self addSubview:self.material];
  }
  return self;
}
- (void)setDark:(BOOL)dark {
  _dark = dark;
  self.material.effect = [UIBlurEffect effectWithStyle:dark ? UIBlurEffectStyleSystemChromeMaterialDark : UIBlurEffectStyleSystemChromeMaterialLight];
}
- (void)layoutSubviews {
  [super layoutSubviews];
  self.material.frame = self.bounds;
}
@end
@interface QProofGlassManager : RCTViewManager
@end
@implementation QProofGlassManager
RCT_EXPORT_MODULE(QProofGlass)
RCT_EXPORT_VIEW_PROPERTY(dark, BOOL)
+ (BOOL)requiresMainQueueSetup { return YES; }
- (UIView *)view { return [QProofGlassSurface new]; }
@end

// Feather the scroll view's own pixels into its parent background.
@interface QProofScrollMaskView : RCTView
@property(nonatomic, assign) CGFloat fadeHeight;
@property(nonatomic, strong) CAGradientLayer *fadeMask;
@end
@implementation QProofScrollMaskView
- (instancetype)initWithFrame:(CGRect)frame {
  if ((self = [super initWithFrame:frame])) {
    self.fadeMask = [CAGradientLayer layer];
    self.fadeMask.colors = @[(id)UIColor.clearColor.CGColor, (id)UIColor.clearColor.CGColor,
                             (id)UIColor.blackColor.CGColor, (id)UIColor.blackColor.CGColor];
    self.layer.mask = self.fadeMask;
  }
  return self;
}
- (void)setFadeHeight:(CGFloat)fadeHeight {
  _fadeHeight = fadeHeight;
  [self setNeedsLayout];
}
- (void)layoutSubviews {
  [super layoutSubviews];
  CGFloat height = CGRectGetHeight(self.bounds);
  if (height <= 0) return;
  CGFloat end = MIN(self.fadeHeight / height, 1);
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  self.fadeMask.frame = self.bounds;
  self.fadeMask.locations = @[@0, @(end * 0.24), @(end), @1];
  [CATransaction commit];
}
@end
@interface QProofScrollMaskManager : RCTViewManager
@end
@implementation QProofScrollMaskManager
RCT_EXPORT_MODULE(QProofScrollMask)
RCT_EXPORT_VIEW_PROPERTY(fadeHeight, CGFloat)
+ (BOOL)requiresMainQueueSetup { return YES; }
- (UIView *)view { return [QProofScrollMaskView new]; }
@end

@implementation MenuElementsEmitter
RCT_EXPORT_MODULE(MenuElementsEmitter)

+ (BOOL)requiresMainQueueSetup { return YES; }

- (instancetype)init
{
  if ((self = [super init])) {
    [[NSNotificationCenter defaultCenter] addObserver:self selector:@selector(menuAction:)
                                               name:@"BlueWalletMenuAction" object:nil];
  }
  return self;
}

- (void)setAvailableActions:(NSArray<NSString *> *)actions
{
  dispatch_async(dispatch_get_main_queue(), ^{
    [MenuElementsController.shared setAvailableActions:actions];
  });
}

- (void)menuAction:(NSNotification *)notification
{
  [self emitOnMenuAction:notification.userInfo[@"action"]];
}

- (void)invalidate
{
  [[NSNotificationCenter defaultCenter] removeObserver:self];
  dispatch_async(dispatch_get_main_queue(), ^{
    [MenuElementsController.shared setAvailableActions:@[]];
  });
}

- (void)dealloc
{
  [[NSNotificationCenter defaultCenter] removeObserver:self];
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params
{
  return std::make_shared<facebook::react::NativeMenuElementsEmitterSpecJSI>(params);
}
@end
