#!/usr/bin/env python3
"""
图片缩放工具 - 将2048x2048像素的图片缩放为64x64像素
Image Scaling Tool - Resize 2048x2048px images to 64x64px
"""

import os
import sys
from PIL import Image
import argparse
import glob

class ImageScaler:
    def __init__(self, input_path, output_path=None, quality=95):
        self.input_path = input_path
        self.output_path = output_path
        self.quality = quality
        self.supported_formats = {'.png', '.jpg', '.jpeg', '.bmp', '.tiff', '.webp'}
    
    def validate_image_size(self, image):
        """验证图片是否为2048x2048像素"""
        width, height = image.size
        if width != 2048 or height != 2048:
            raise ValueError(f"图片尺寸必须为2048x2048像素，当前尺寸为{width}x{height}像素")
    
    def scale_image(self, image):
        """将图片缩放为64x64像素"""
        return image.resize((64, 64), Image.Resampling.LANCZOS)
    
    def process_single_image(self, input_file, output_file=None):
        """处理单个图片文件"""
        try:
            print(f"正在处理: {input_file}")
            
            with Image.open(input_file) as img:
                # 验证图片尺寸
                self.validate_image_size(img)
                
                # 缩放图片
                scaled_img = self.scale_image(img)
                
                # 确定输出文件名
                if output_file is None:
                    if self.output_path:
                        if os.path.isdir(self.output_path):
                            filename = os.path.basename(input_file)
                            output_file = os.path.join(self.output_path, filename)
                        else:
                            output_file = self.output_path
                    else:
                        # 在原文件名后添加_scaled后缀
                        name, ext = os.path.splitext(input_file)
                        output_file = f"{name}_scaled{ext}"
                
                # 保存图片
                scaled_img.save(output_file, quality=self.quality)
                print(f"✓ 缩放完成: {output_file}")
                
                return True
                
        except Exception as e:
            print(f"✗ 处理失败 {input_file}: {e}")
            return False
    
    def process_directory(self):
        """处理目录中的所有图片"""
        if not os.path.isdir(self.input_path):
            raise ValueError(f"输入路径不是目录: {self.input_path}")
        
        # 创建输出目录（如果指定了输出目录）
        if self.output_path and not os.path.exists(self.output_path):
            os.makedirs(self.output_path)
        
        # 查找所有支持的图片文件
        image_files = []
        for ext in self.supported_formats:
            pattern = os.path.join(self.input_path, f"*{ext}")
            image_files.extend(glob.glob(pattern))
            pattern = os.path.join(self.input_path, f"*{ext.upper()}")
            image_files.extend(glob.glob(pattern))
        
        if not image_files:
            print(f"在目录 {self.input_path} 中未找到支持的图片文件")
            return
        
        print(f"找到 {len(image_files)} 个图片文件")
        
        success_count = 0
        for image_file in image_files:
            if self.process_single_image(image_file):
                success_count += 1
        
        print(f"\n处理完成: {success_count}/{len(image_files)} 个文件成功缩放")
    
    def run(self):
        """运行图片缩放工具"""
        try:
            if os.path.isfile(self.input_path):
                # 处理单个文件
                self.process_single_image(self.input_path)
            elif os.path.isdir(self.input_path):
                # 处理目录
                self.process_directory()
            else:
                raise ValueError(f"输入路径不存在: {self.input_path}")
                
        except Exception as e:
            print(f"错误: {e}")
            return 1
        
        return 0

def main():
    parser = argparse.ArgumentParser(
        description="图片缩放工具 - 将2048x2048像素的图片缩放为64x64像素",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
使用示例:
  # 缩放单个图片
  python image_scaler.py input.png
  
  # 缩放单个图片并指定输出文件
  python image_scaler.py input.png -o output.png
  
  # 缩放目录中的所有图片
  python image_scaler.py /path/to/images/
  
  # 缩放目录中的图片并指定输出目录
  python image_scaler.py /path/to/images/ -o /path/to/output/
  
  # 设置图片质量（1-100，默认95）
  python image_scaler.py input.png -q 90
        """
    )
    
    parser.add_argument('input', help='输入图片文件或目录路径')
    parser.add_argument('-o', '--output', help='输出文件或目录路径')
    parser.add_argument('-q', '--quality', type=int, default=95, 
                       help='输出图片质量 (1-100，默认95)')
    
    args = parser.parse_args()
    
    # 验证质量参数
    if args.quality < 1 or args.quality > 100:
        print("错误: 质量参数必须在1-100之间")
        return 1
    
    # 创建缩放器并运行
    scaler = ImageScaler(args.input, args.output, args.quality)
    return scaler.run()

if __name__ == "__main__":
    sys.exit(main())
